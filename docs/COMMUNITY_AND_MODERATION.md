# 社区内容模型、审核状态机与安全不变量

> 适用项目：`hengshan-park`（前端 `hengshan-park/web/src/features/community/**`、后端 `hengshan-park/api/src/**`、控制面站点模块 `project-60/dashboard/src/modules/`）

---

## 一、公演 UGC 资格策略（`PerformanceUGCPolicy`）

公演能否发帖/评论由服务端独立表 `performance_ugc_policies` 控制，与地图是否取景、前端当前日期完全解耦：
- **资格枚举**：`held_confirmed | announced_confirmed | needs_verification | cancelled`。
- **独立控制轴**：`text_posts_enabled`、`allowed_attachment_kinds`、`new_posts_mode`（`open | frozen`）、`comments_mode`（`open | frozen`）、`moderation_mode_override`（`pre_moderation | post_moderation`）、`policy_revision`。
- **并发与事务绑定**：政策版本在签发上传票据、创建/提交帖子与审核发布时实时检查并绑定进同一 D1 事务；公演取消冻结新投稿但保留既有合法讨论，不级联删除 UGC。

---

## 二、帖子模型、公开信息流与文字封面

### 1. 不可变修订与公开流规则
- **实体分离**：`posts`（作者、稳定 `performance_id`、正文/封面、状态与公开 `comment_count`）+ `post_revisions`（不可变修订快照与附件清单）+ `community_post_states`（公开指针 `public_revision`、审核轴 `review_state`、`publication_rule`）。
- **信息流规则**：
  - 固定排序：`publishedAt DESC, id DESC`（修改帖子不把旧帖顶回首页）；
  - 三级范围：全站最新 → 选定城市的笔记 → 选定单场公演（切换范围清空底端搜索并取消旧请求）；
  - 中文检索：基于 `post_revisions` + `cover_search_text` 生成列（`0005`）构建 public-only FTS5 trigram 索引，短词与 emoji 回退参数化 `instr`；
  - 签名游标：HMAC-SHA256 绑定 `(scope, q, asOf, order)`，15 分钟有效期，隐藏/删除即时从后续读面剔除。

### 2. 受控文字封面（`CoverSpec`）
- 字段：`schemaVersion, template, templateVersion, fontVersion, palette, title, subtitle, align, aspect, seed`（默认 4:5，模板：弯月便签 / 轨道回声 / 巡演票根）。
- 由 React/CSS 组件在编辑器与流内共享渲染，**纯文本可选中可复制**，禁止任何用户 HTML、自定义 SVG 或远程字体/背景 URL；封面变更随修订一同进入审核。

---

## 三、已公开帖子编辑再审（J2 / `reviewed_replacement`）

已公开帖子支持作者发起修订编辑，采用双版本隔离机制（`X-LWCC-Post-Edit-Version: lwcc.posts.edit.v1`）：
1. **旧版持续可见**：当新修订处于 `pending_review` 或被 `rejected` 时，公开信息流与详情页**继续展示原 `public_revision`**，不暴露未审稿。
2. **原子替换切换**：新修订通过审核后，在同一个 D1 batch 内将 `public_revision` 原子切换至新修订，同步升降格旧/新修订的私有/公开媒体资产状态并刷新 FTS。
3. **修订冲突保护**：所有状态更新强制携带 `expectedContentRevision + expectedStateRevision` 双 CAS，并发修改返回 `409`。

---

## 四、两层评论、举报与 14 天申诉恢复矩阵

### 1. 两层评论（`comments-v2` / `comments-write-v2` / `comments-moderation-v2`）
- 仅支持根评论 + 第二层回复（禁止无限嵌套），编辑不可更改 `postId` 与 `threadRootId`。
- **墓碑与计数分离**：
  - 作者删除建立 `author_delete_hold`（**永久终态，不可恢复**）；
  - 工作人员隐藏建立 `staff_hide_hold`（根评论隐藏展示占位墓碑「该评论已隐藏」，其下独立回复仍可见）；
  - 公开 `comment_count` / `reply_count` 严格排除 `hidden` 与 `deleted` 评论；`hide` 递减、`restore` 重算递增。

### 2. 统一举报（`reports-v2`）
- **可举报范围**：仅限当前合法公开可见的帖子或评论（隐藏/删除目标一律拒绝，防存在性泄露）。
- **7 类理由**：`spam | harassment | hate | violence | sexual | misinformation | other`（仅文本 `note ≤ 500` NFC 码点，首期无附件/URL）。
- **去重与限流**：同一举报人 + 同一目标只允许 1 个未决案件（`duplicate_open` 409 返回原案件引用）；账号级固定 UTC 分钟窗 **5 次/分钟**（不消耗媒体周额度）。
- **分诊解耦**：`received -> triaging -> resolved | dismissed`（triage 入队不直接修改内容公开态，实际隐藏须走独立审核动作并通过 `dispositionRef` 绑定）。

### 3. 申诉与对称恢复（`appeals-v2`）
- **可申诉范围**：仅限作者本人，且仅针对两类决定——`pre_moderation`/替换稿 `rejected`，或工作人员 `staff_hide_hold`；作者删除的 `deleted` 终态与 `hidden_root_suppression` 永久不可申诉。
- **数量与时限**：同一目标最多 **1 个**未决申诉（`submitted | under_review`）；每次决定在 **14 天（`1,209,600,000 ms`）** 内最多提交 1 次，`dismissed`/`upheld` 为该次决定终态不可重开。
- **恢复前置全量重检**：执行 `posts:restore`、`comments:restore` 或申诉 `uphold` 时，同事务实时重检：① 操作者在线权限与本人回避；② 目标作者未被封禁（`denied = 0`）；③ 评论的父帖及根评论合法公开；④ 公演政策仍允许公开（非 `cancelled` / `needs_verification`）；⑤ 关联媒体资产全部就绪且未被隔离/删除。

---

## 五、审核权限边界与前端四类生命周期

### 1. 角色与能力边界（跨四层强拒绝）
| 角色 | 允许动作 | 硬性禁止（校验器 / Step-Up / 路由 / SQL 触发器四层拒绝） |
| --- | --- | --- |
| **`volunteer`** | 仅在获授权 `performanceIds` 范围内：`posts:approve/reject/flag`、`comments:approve/reject/flag`、`reports:triage`、`appeals:triage`、`appeals:review`（仅针对 `rejected` 申诉） | **严禁**任何 `hide`、`restore`、针对 `staff_hide_hold` 申诉的 `appeals:resolve`、用户封禁、政策变更、额度修改；**严禁本人审批本人内容** |
| **`admin`** | 全局或指定范围的全部审核、`posts:hide/restore`、`comments:hide/restore`、`appeals:resolve`、有界批量审核（≤ 20 项）、政策与媒体运维 | 同样遵守**本人回避**（`actorId !== target.authorId`） |

所有管理写操作统一校验：**精确 `Origin` + JSON + 在线 IAM + CSRF + 四 Expected 连续性头 + `Idempotency-Key` + 一次性 Step-Up Proof + 双 CAS + 不可变审计 + `by-key` 原键恢复**。

### 2. 前台状态四类生命周期（`src/features/community`）
1. **可信身份与 Epoch**：装配层持有，账号切换或可信失权时立即清空私有投影、取消在途读请求并拒绝迟到回填。
2. **未决命令**：由编辑器/动作控制器持有，绑定 `(actor, target, command, Idempotency-Key)`；`busy`/`unknown` 状态在收起窗体、切换范围或详情时保持，直到原键确认或可信失权清理（跨浏览器刷新不持久化恢复）。
3. **读取与缓存**：按 `(scope, q, schema, epoch)` 建键，保留作用域内已加载累计页与滚动锚点。
4. **呈现与焦点**：收起隐藏时设置 `inert`、释放不必要观察器并恢复触发焦点；不销毁未决命令实例。
