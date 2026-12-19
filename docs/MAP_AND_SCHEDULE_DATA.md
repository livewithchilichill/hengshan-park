# 地图边界、城市锚点与演出日程数据规格

> 适用项目：`hengshan-park`

---

## 一、地图边界示意与数据来源

### 1. 示意性质与来源校验
- 本仓库只发布用于演出行程交互的派生示意底图 `web/public/data/china-approved.geojson`。该图仅作交互示意参考，不作为测绘或行政区划依据，不附带审图号；标准地图请参考自然资源部标准地图服务系统（`http://bzdt.ch.mnr.gov.cn/`）。
- `web/public/data/map-manifest.json` 的 `status: verified` 只表示派生几何通过技术结构与 SHA-256 校验，不表示地理精度或官方批准。
- 原始参考母版与栅格预览不随本仓库发布，也不进入 `web/public/data/`；`--derived-only` 模式只读取派生几何，不读取母版。
- **派生运行时文件**：`web/public/data/china-approved.geojson`（532,801 字节，10 个分组边界要素 + 真实陆地填充几何，15,866 个边界顶点，SHA-256 `a00072616ffd5294f7d69fa9d65eb22239f14ea47f7e678161340606122d03f5`）。

### 2. 地理配准参数
原始印刷矢量仅含页面坐标且未标注 CRS，通过独立控制点回归换算至 WGS84：
- **主图**：使用 33 个省会/驻地符号中心对照 GeoNames WGS84 坐标，采用**球面 Albers 等积圆锥投影**（`n = 0.5762868388310555`，`C = 1.3084484254853885`，中央经线 `105°`）拟合，控制点均方根残差 `7.335 km`、最大残差 `20.868 km`。
- **南海诸岛附图**（独立比例尺 `1:14,800,000`）：使用南宁、海口、澳门、香港、广州及永兴岛、曾母暗沙、万安滩共 8 个控制点（`3.97°N–23.12°N`）独立拟合**球面 Lambert 正形圆锥投影**（`n = 0.2992358596450848`，RMSE `1.3106` 源点，最大残差 `1.7837` 源点），不用主图模型向南外推。

### 3. 运行时几何契约与 Equal Earth 周期性投影
- **坐标系铁律**：边界与点位严格采用 WGS84 `[longitude, latitude]`，严禁混入 GCJ-02、BD-09 或非有限坐标；边界要素必须包含 `national`、`maritime`、`province` 三类 `boundaryType`。
- **Equal Earth 周期性扩展**（`web/src/components/WorldMap.tsx`、`web/src/lib/map-geometry.ts`）：使用 D3 `EqualEarthRaw` 对经度做整数倍周期拼接 `X(λ, φ, n) = EqualEarthRaw(λ + 2πn, φ).x`（投影接缝误差 `< 5e-13` px），填充层与海岸线描边分离绘制，防止抗子午线裁剪产生虚假闭合边。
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
| **合计** | **361** | 导出于 `web/src/data/cities.ts`，完整快照 `web/src/data/prefecture-anchors.json` |

- **坐标来源与归属**：全部经纬度取自 2026-10-02 下载的 **GeoNames Gazetteer**（`CN`/`TW`/`HK`/`MO`，`WGS84`），遵循 **CC-BY 4.0** 许可：`Contains GeoNames data, licensed under Creative Commons Attribution 4.0.`（<https://www.geonames.org/>，<https://creativecommons.org/licenses/by/4.0/>）。
- **稳定 ID 与历史限制**：旧 42 点、佛山（`foshan`）及秦皇岛（`qinhuangdao`）等应用 ID 永久保持；行政名录明确标记为 `historical-snapshot-not-2026-certified`；城市驻地锚点不等同于精确演出场馆坐标。

---

## 三、43 场演出日程数据契约

当前单一运行时清单为 `web/public/data/schedule.json`（SHA-256 受保护基线校验），共 **43** 场公演（34 场 `held_confirmed`、9 场 `announced_confirmed`）。

### 1. 核心字段与核验不变量
- **独立建模**：`status` 为 `documented | announced | cancelled`；`evidence` 保存 `scheduleConfidence` / `venueConfidence`（`high|medium|low`）、`occurrence`（`confirmed|unverified`）与非空 `note`。
- **严格隔离原则**：
  - 时间经过不会自动把 `announced` 升级为 `documented`；
  - `documented` 不允许与 `unverified` 或 `scheduleConfidence: low` 组合；
  - 确定发生但具体日不明时，使用 `date: null` + 真实 `year`（禁止填 `01-01` 占位），不参与历史地图取景；
  - 禁止从稳定 `id` 中的旧日期片段反推演出日期；
  - 被列为排除来源的站点及其子域在主来源与附加来源中均被拒绝；
  - 前台日程只打开站内详情，源码中的核查 `sourceUrl` 仅作审计，不直接渲染成外跳链接。
- **取消与排除语义**：误录或撤下通过 `excludeStopIds` 移出活动列表并防旧批复原；取消保留原稳定 ID 与历史讨论（更新状态而非另建「取消场次」，更不级联删帖）。
- **公开备注口径**：`evidence.note` 与 `additionalSources` 仅记录客观、可公开核对的事实与来源，不记录内部维护者沟通过程或历史存档痕迹。

### 2. 校验与更新
- 日程校验随 `npm run check` 与 `npm run test` 自动执行；更新须保持 43 场演出的稳定 ID、日期、场馆事实与来源约束，并重新校验整个快照。
- 任何导入或更新先完整校验，再原子替换清单；无效日期、重复 ID 或试图恢复已撤下场次都会拒绝整批更新。
- 后续如扩展公演事实、证据版本化或控制面板编辑，应在保持地图资产只读与 `performance_id` 稳定的前提下另行设计。
