# 地图边界、城市锚点与演出日程数据规格

> 适用项目：`hengshan-park`  
> 保护资产校验命令：`npm run validate:map -- --require-verified` 与 `npm run schedule:validate`

---

## 一、自然资源部标准地图配准与投影边界

### 1. 官方来源与哈希锁定
项目保存了自然资源部标准地图服务系统（`http://bzdt.ch.mnr.gov.cn/`）提供的原始参考矢量与预览图，不以第三方边界多边形替代：
- **图名与版次**：中国地图 1∶740万 对开，界线版，无邻国，无河流，线划一
- **官方记录 ID**：`4o28b0625501ad13015501ad2bfc2187`
- **原图审图号**：`GS(2023)2767号`（独立南海诊断参考另存有 `GS(2020)4619号` / `4o28b0625501ad13015501ad2bfc0480`）
- **原 EPS 文件**：`public/data/china-official-reference.eps`（20,165,997 字节，SHA-256 `8709aa9590acaef2926fab9ad6979665c7caf8469ec7186ea33edeb9838368cc`）
- **派生运行时文件**：`public/data/china-approved.geojson`（532,801 字节，10 个分组边界要素 + 真实陆地填充几何，15,866 个边界顶点，SHA-256 `a00072616ffd5294f7d69fa9d65eb22239f14ea47f7e678161340606122d03f5`）
- **复现命令**：`node scripts/map/trace-standard-map.mjs`（纯 Node 内置模块解析二进制 CorelDRAW X8 EPS 中的 3,327 个对象）。

### 2. 地理配准模型与精度边界
原 EPS 仅含印刷页面坐标且无标注 CRS，通过独立控制点回归转至 WGS84：
- **主图**：使用 33 个省会/驻地符号中心对照 GeoNames WGS84 坐标，采用**球面 Albers 等积圆锥投影**（`n = 0.5762868388310555`，`C = 1.3084484254853885`，中央经线 `105°`）拟合，控制点均方根残差 `7.335 km`、最大残差 `20.868 km`。
- **南海诸岛附图**（独立比例尺 `1:14,800,000`）：使用南宁、海口、澳门、香港、广州及永兴岛、曾母暗沙、万安滩共 8 个控制点（`3.97°N–23.12°N`）独立拟合**球面 Lambert 正形圆锥投影**（`n = 0.2992358596450848`，RMSE `1.3106` 源点，最大残差 `1.7837` 源点），绝不用主图模型向南外推。
- **合规声明边界**：`map-manifest.json` 的 `status: verified` 仅证明源文件与派生几何通过技术哈希与结构校验；**经过投影与配准的网页派生图不等同于官方测绘坐标，也不自动继承原图的官方审图批准**。公开正式发布前须按用途独立核实审图与测绘要求。

### 3. 运行时数据契约与 Equal Earth 周期性投影
- **坐标系铁律**：边界与点位严格采用 WGS84 `[longitude, latitude]`，严禁混入 GCJ-02、BD-09 或非有限坐标；边界要素必须包含 `national`、`maritime`、`province` 三类 `boundaryType`。
- **Equal Earth 周期性扩展**（`src/components/WorldMap.tsx`、`src/lib/map-geometry.ts`）：使用 D3 `EqualEarthRaw` 对经度做整数倍周期拼接 `X(λ, φ, n) = EqualEarthRaw(λ + 2πn, φ).x`（投影接缝误差 `< 5e-13` px），填充层与海岸线描边分离绘制，防止抗子午线裁剪产生虚假闭合边。
- **相机取景范围**：初始与重置视野仅包裹**过去且 `documented` 且已定位**的公演点；无记录时桌面回退世界视图、移动端回退亚洲视图；选中城市不会把已更近的首页缩放拉远。

---

## 二、361 个全国隐藏城市锚点

| 分类 | 数量 | 口径与来源 |
| --- | ---: | --- |
| 大陆地级市 | 293 | 国家统计局 2023 年区划镜像（`2023-06-30` 快照，`WTFPL`） |
| 自治州 / 地区 / 盟 | 30 / 7 / 3 | 大陆地级行政区（合共 **333** 个），多以驻地聚落为锚点 |
| 直辖市 | 4 | 北京、天津、上海、重庆 |
| 台湾地区市县级补充 | 22 | 6 直辖市 + 3 省辖市 + 13 县（`taiwan-city-county`） |
| 特别行政区锚点 | 2 | 香港、澳门 |
| **合计** | **361** | 导出于 `src/data/cities.ts`，完整快照 `src/data/prefecture-anchors.json` |

- **坐标来源与归属**：全部经纬度取自 2026-10-02 下载的 **GeoNames Gazetteer**（`CN`/`TW`/`HK`/`MO`，`WGS84`），遵循 **CC-BY 4.0** 许可（发布须保留署名 `Contains GeoNames data, licensed under Creative Commons Attribution 4.0.`）。
- **稳定 ID 与历史限制**：旧 42 点、佛山（`foshan`）及秦皇岛（`qinhuangdao`）等应用 ID 永久保持；行政名录明确标记为 `historical-snapshot-not-2026-certified`；城市驻地锚点不等同于精确演出场馆坐标。
- **再生成命令**：`node src/data/import-prefecture-anchors.mjs --geonames-root=<archived-sources>` 并运行 `npx vitest run src/data/cities.test.ts`。

---

## 三、43 场演出日程数据契约

当前单一运行时清单为 `public/data/schedule.json`（SHA-256 受保护基线校验），共 **43** 场公演（34 场 `held_confirmed`、9 场 `announced_confirmed`）。

### 1. 核心字段与核验不变量
- **独立建模**：`status` 为 `documented | announced | cancelled`；`evidence` 保存 `scheduleConfidence` / `venueConfidence`（`high|medium|low`）、`occurrence`（`confirmed|unverified`）与非空 `note`。
- **严格隔离原则**：
  - 时间经过不会自动把 `announced` 升级为 `documented`；
  - `documented` 不允许与 `unverified` 或 `scheduleConfidence: low` 组合；
  - 确定发生但具体日不明时，使用 `date: null` + 真实 `year`（禁止填 `01-01` 占位），不参与历史地图取景；
  - 禁止从稳定 `id` 中的旧日期片段反推演出日期；
  - `df962388.com` 及其全部子域被校验器永久拉黑，主来源/附加来源均拒绝；
  - 前台日程只打开站内详情，源码中的核查 `sourceUrl` 仅作审计不直接渲染成外跳链接。
- **取消与排除语义**：误录或撤下通过 `excludeStopIds` 移出活动列表并防旧批复原；取消保留原稳定 ID 与历史讨论（更新状态而非另建「取消场次」，更不级联删帖）。

### 2. 更新、导入与 `S6-EVENTS-01` 演进
- **现有导入工具**：
  - 校验：`npm run schedule:validate`
  - 合并更新：`npm run schedule:import -- path/to/updates.json`
  - D1 同步：写入生产 D1 前须确认 `updatedAt` 递增（避免触发 `0001` 迁移中“同版本异校验和”单调性拒绝陷阱），并执行全量 43 场计划 SQL（切勿重跑早期单条锚点子集 SQL，否则尾部归档逻辑会冻结其余 42 场）。
- **707o.cc 只读审计边界**：`npm run audit:707o` / `audit:707o:notes` 仅生成脱敏线索报告，禁止把 707o 布局坐标或未核 `done` 状态直接覆盖本站日程。
- **`S6-EVENTS-01`（后续排期，独立运维演进项）**：在保持地图资产只读与 `performance_id` 稳定的前提下，于控制面板提供公演事实/证据编辑与不可变版本化快照（ETag）发布能力，替代手动 `schedule:import`。
