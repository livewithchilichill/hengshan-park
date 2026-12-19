# 媒体资产、Live Photos、周额度与外链播放器

> 适用项目：`hengshan-park`  
> 技术路线：Option A（私有 R2 + 纯 TS 确定性字节清洗 + Cloudflare Queues/DLQ，永久禁用 Cloudflare Stream 与原生视频）

---

## 一、S4 图片生命周期与异步运维

### 1. 安全上限（`@lwcc/contracts/media-v2`）
- **允许格式**：`image/jpeg`、`image/png`、`image/webp`、`image/avif`（严格魔数与容器嗅探校验，格式不匹配直接 400）。
- **硬上限**：单文件 `<= 15,000,000` bytes（15 MB）、单边 `<= 32,768` px、总像素 `<= 40,000,000`（防止尺寸炸弹）、单帖附件 `<= 20` 个、`alt` 文本 `<= 300` NFC 码点、上传票据 TTL `900s`。

### 2. 隐私剥离与冻结流转
1. **上传与暂存**：`POST /upload-url` 签发短期写票据 → `PUT /upload/:assetId` 写入 R2 `staging/{assetId}/raw` → `POST /finalize` 触发 `ImageSanitizerPort`（纯 TS）。
2. **物理剥离元数据**：移除 JPEG `APP1/APP13/COM`、PNG `eXIf/tEXt/iTXt/zTXt/tIME`、WebP `EXIF/XMP`、AVIF `Exif/mime(xmp)`；销毁 `raw` 并写入 `staging/{assetId}/sanitized`，置状态 `verified_private` 并入队 `media_outbox_events`（`media.derive_variants`）。
3. **帖子绑定与公开切换**：
   - 发帖/修订时在同一次 D1 批中写入不可变关联表 `post_revision_attachments`（单资产不可跨帖复用），并固化至 R2 `frozen/{assetId}/master`；
   - 待审版本绑定为 `frozen_private`，仅在审核通过并切为 `public_revision` 时升格 `frozen_public`；
   - **即时下架保障**：帖子被 `hide` 或 `delete` 时，同事务把独占关联资产退回 `frozen_private` 并递增 `delivery_epoch`；请求旧公开 URL 立即返回 `404`；若后续 `restore`，升级至新 `?v={deliveryEpoch}` 规避历史负缓存。
4. **交付隔离**：
   - 私有预览（`GET .../preview`，仅作者或持权审核员）：`Cache-Control: private, no-store`。
   - 公开交付（`GET https://media.livewith.cc/api/community/media/assets/:assetId/:variant?v={epoch}`）：带匹配 `v` 时返回 `Cache-Control: public, max-age=31536000, immutable`、`Content-Security-Policy: default-src 'none'; sandbox`、`Cross-Origin-Resource-Policy: cross-origin`。

### 3. 异步 Outbox、DLQ 与 `09 media-ops`
- `media_outbox_events` 支持幂等去重、租约锁与最多 **5 次**退避重试，耗尽转入 `media_dlq_events`。
- 后台 `09 media-ops` 工作台仅对 `admin` 开放 `media:retry`（重放 DLQ）与 `media:reconcile`（清理过期暂存、解锁超期租约、补齐缺失变体）Step-Up 操作（Volunteer 仅只读可见）。

---

## 二、S5 Live Photos（实况照片）与周额度账本

### 1. 双轨资产模型与 Android 自动拆分
- 每张 Live Photo（`kind: 'motion'`）由 **1 条静态图轨**（`media_assets`）+ **1 条伴随动态轨**（`live_photo_assets`，`video/mp4` 或 `video/quicktime`）组成。
- **Android Motion Photo 单文件拆分**：前端 `MediaUploadDrawer` 与后端 `splitAndroidMotionPhotoJpeg` 均支持从单个 JPEG 尾部（`MotionPhoto_Data` / `MicroVideoOffset` / JPEG `FFD9` 后有效 `ftyp`）拆出静态图与 MP4 后分别直传 `/still` 与 `/motion`。
- **动态轨清洗（`apps/api/src/motion-sanitizer.ts`）**：
  - 硬上限：`<= 8,000,000` bytes（8 MB）、宽高 `<= 1,920` px、名义时长 `<= 3,000 ms`（允许 `+50 ms` 容器取整容差，即实测 `1..3,050 ms`；拒绝未知哨兵时长 `0xFFFFFFFF`）、视频编码限于 `avc1 | avc3 | hvc1 | hev1`；
  - 物理剥离 `udta`、`meta`、`uuid` 及 QuickTime 位置/设备原子（`com.apple.quicktime.location.ISO6709`、`©xyz`、机型/序列号等），并自底向上重算容器长度及重定位 `moov` 内的 `stco`（32 位）/ `co64`（64 位）chunk 偏移，保持浏览器 `<video>` 字节级可播；
  - 单帖最多 **1 个** Live Photo（计入总附件 ≤ 20 上限）。
- **双态同步与 Range 206 交付**：`GET .../motion`（路由必须注册在 `/:variant` 通配之前）同时校验 `media_assets.state = 'frozen_public'`、`live_photo_assets.motion_state = 'frozen_public'` 及所在帖子处于公开修订，支持 `HTTP 206 Partial Content`。

### 2. 自然周额度账本与后台 `11 motion-quota`
- **周窗口**：固定 **`Asia/Shanghai`（UTC+8）自然周**，每周一 `00:00:00+08:00` 翻新；默认每账号每周 **5 个**（可在 1..100 调节），并发未完成上传尝试上限 **2 个**（1..10）。
- **Append-Only 账本**：`motion_quota_ledger` 经 SQL 触发器禁止 `UPDATE`/`DELETE`；仅当双轨均通过清洗验证并进入 `verified_private` 时才原子扣减 1 额度；校验失败转入 `quarantined` 并释放并发槽位，**不扣额度**。
- **后台配置面**：Tab `11 motion-quota` 支持策略修改（带 `expectedRevision` CAS，且 **`nativeVideoEnabled` 永久锁定 `false`**，数据库约束 `CHECK (native_video_enabled = 0)`）及通过五段 Step-Up 发放临时追加 `credit`。

---

## 三、Click-to-Embed 官方外链视频

- **允许平台白名单**：仅限 **YouTube**（单视频 `watch?v=` / `youtu.be/` / `shorts/`，11 位 ID，映射为 `https://www.youtube-nocookie.com/embed/{id}?autoplay=1&rel=0`）与 **Bilibili**（`BV...` / `av...`，映射为 `https://player.bilibili.com/player.html`）。
- **隐私与交互铁律**：
  1. 信息流与帖子详情初始化渲染**零第三方网络请求**（只显示本地安全封面/平台卡）；
  2. 用户显式点击激活后才挂载官方 `iframe`（告知将向第三方发起请求）；
  3. 列表与详情页共享全局 **单播放器 Mutex**：同一时间全屏只允许 1 个外链播放器处于激活态，离开详情或切走时卸载 `iframe`；
  4. 严格校验证明 HTTPS、精确 hostname、无凭据、无自定义端口，拒绝短链跳转与任意 `iframe`/HTML 注入。
