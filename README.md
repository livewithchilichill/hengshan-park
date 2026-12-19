# Live with ChiliChill — hengshan-park

`hengshan-park` 是 Live with ChiliChill 的第一站仓库：公演地图、日程、现地笔记、帖子、评论、媒体与 Live Photo、举报申诉、内容审核，以及第一站运营控制台模块。身份、Passport、Step-Up 签发和共享 `@lwcc/*` 包由 `livewithchilichill/project-60` 仓库提供。

本仓原创软件代码采用 GNU Affero General Public License v3.0 或更高版本（AGPL-3.0-or-later）。

## 目录

| 目录 | 职责 |
| --- | --- |
| `web/` | 地图主站与现地笔记独立站；保留派生几何 `public/data/china-approved.geojson`、`schedule.json`、`map-manifest.json`、字体 OFL 1.1 文本与 GeoNames CC BY 4.0 署名 |
| `api/` | 公开读、内容写、评论、举报、申诉、审核、媒体、Live Photo、内容安全与本站 Step-Up 消费；包含 `0001_community_baseline.sql` |
| `console/` | `@lwcc/hengshan-park-console` 第一站运营模块 |
| `scripts/` | 派生几何/日程校验、Web 资源校验、仓库边界、schema 耦合与迁移基线预检 |
| `docs/` | 领域文档 |

原版地图母版与栅格预览（EPS/JPG）不进入本仓。派生底图 `china-approved.geojson` 仅作演出行程示意参考，不作为测绘依据，也不附带审图号；标准地图请参考自然资源部标准地图服务系统。地图校验使用 `--derived-only`，只验证派生几何与记录的来源哈希，不读取母版。

## 消费 `project-60` 的六个 `@lwcc/*` 共享包

本仓只消费来自 `livewithchilichill/project-60` 的六个共享包：`@lwcc/contracts`、`@lwcc/browser-ports`、`@lwcc/identity-protocol`、`@lwcc/edge-core`、`@lwcc/ui`、`@lwcc/console-sdk`。

根 `package.json` 的 `dependencies` 与 `overrides` 直接固定引用 `livewithchilichill/project-60` 的公开 GitHub Release 不可变 `.tgz` 地址（`packages-v0.1.0`），并在 `package-lock.json` 中锁定 SHA-512 完整性校验。无需密钥、无需同级目录，任意独立克隆或云端沙箱均可直接执行 `npm ci`。

升级共享包时：先在 `project-60` 推送新的 `packages-v*` tag 并等待 Release 发布完成，再更新本仓根 `package.json` 中 `dependencies` 与 `overrides` 的六个 Release URL，重跑 `npm install`、`npm ci`、`npm run check && npm run build && npm run test` 验证。

如需在本地同时联调 `project-60` 未发布的改动，可在同级 `project-60` 目录执行 `npm run pack:packages`，临时用 `file:../.packed-lwcc/lwcc-*-0.1.0.tgz` 覆写测试（切勿提交本地 `file:` 路径）。

## 开发与验证

需要 Node.js 24 或更高版本。

```sh
npm ci
npm run check
npm run build
npm run test
```

- `npm run check`：仓库边界、schema 耦合、迁移基线预检、地图派生几何校验（`--derived-only --require-verified`）、日程校验，以及 `web` / `api` / `console` 各自的类型检查（`tsc -p tsconfig.json`）。
- `npm run build`：`npm run build --workspaces --if-present`（导出 `web` 直接执行 `vite build --configLoader native`，`api` 构建 Worker），随后 `scripts/check-web-assets.mjs` 在内存中重建并逐字节复核 Web 产物与资源预算。
- `npm run test`：地图校验自检与根脚本单测（`validate-map-data.test.mjs`、`manage-tour-schedule.test.mjs`），各 workspace 测试（`web` 的 Vitest 默认排除约 15 分钟的性能基准 `src/lib/map-perf.bench.test.ts`，`api` 含真实 workerd + D1 冒烟测试 `test/worker.workerd.smoke.mjs`，`console` 单测）。`web` / `api` 测试依赖先执行 `npm run build`。
- `npm run test:bench --workspace @lwcc/hengshan-park-web`：仅手动运行地图每帧性能基准，不进入默认 `npm run test` 与 CI。

本地仅使用全零占位 `database_id`；真实 staging/production 资源 ID 与密钥由仓库之外的部署覆盖注入。漏洞报告方式见 [SECURITY.md](SECURITY.md)。

## 许可与归属

Copyright © 2026 zukunftsholz<br>
Copyright © 2026 Contributors to PNIC / Live with ChiliChill Network

- 本仓原创软件代码采用 [GNU Affero General Public License v3.0 or later](LICENSE)（`AGPL-3.0-or-later`）开源；修改后以网络服务形式对外提供时，须依 AGPLv3 第 13 条向网络用户提供对应源码获取入口。第三方资产与依赖许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- 本项目由 zukunftsholz 代表厚嘴唇星网络信息中心（PNIC）与 Live with ChiliChill 网群维护，简称 PNIC & Lw/CC，门户 <https://nic.livewith.cc>。这是一个非商业乐迷社区项目，与独立音乐组合 ChiliChill 无官方关联；相关品牌名称与演出资料仅作非商业合理使用，商业复用或无关部署须移除相关标识，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
