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

本仓只消费来自 `livewithchilichill/project-60` 的 `@lwcc/contracts`、`@lwcc/browser-ports`、`@lwcc/identity-protocol`、`@lwcc/edge-core`、`@lwcc/ui`、`@lwcc/console-sdk`。各 workspace 的 `package.json` 将版本固定为 `0.1.0`。支持两种交付方式：

### 离线 `.tgz` 包目录（本次本地干跑与 CI 模式）

根 `package.json` 的 `dependencies` 以相对路径 `file:../.packed-lwcc/lwcc-*-0.1.0.tgz` 指向仓库同级的离线包目录，不含任何本机绝对路径。生成与安装步骤：

1. 在 `project-60` 树内执行 `npm ci && npm run pack:packages`，生成六个 `lwcc-*.tgz` 到其同级的 `.packed-lwcc/`。
2. 确认本仓位于 `project-60` 同级的 `hengshan-park/`，使 `../.packed-lwcc/` 可被六个相对路径解析。
3. 在本仓根目录执行 `npm ci`。

`.github/workflows/ci.yml` 通过只读 GitHub App 临时令牌从私有的 `livewithchilichill/project-60` 检出源码，并用其 `scripts/pack-packages.mjs` 在 `../.packed-lwcc/` 生成同样六个包；需要配置 `LWCC_PROJECT60_APP_CLIENT_ID` variable 与 `LWCC_PROJECT60_APP_PRIVATE_KEY` secret（App 仅授予 `livewithchilichill/project-60` 的 `Contents: Read-only` 权限）。离线目录中必须恰好存在六个 `lwcc-*.tgz`。

跨仓 CI 显式钉住 `.github/workflows/ci.yml` 中的 `PROJECT60_REF` 提交 SHA，不跟随浮动分支；检出并打包后立即清理 `.project-60-src`。升级共享 `@lwcc/*` 包时，需先将更新推送到 `project-60`，更新本仓 `.github/workflows/ci.yml` 的 `PROJECT60_REF`，再重跑 `npm ci` 验证。

### 私有 GitHub Packages 模式

1. 在 `project-60` 发布六个包到 `https://npm.pkg.github.com`（使用具有 `packages:write` 的令牌）。
2. 将根 `package.json` 的六个 `file:` 地址替换为 `0.1.0`，并可删除离线 `.packed-lwcc` 目录；workspace 清单中的版本无需修改。
3. 配置私有 registry 与令牌，例如根 `.npmrc`：

   ```ini
   @lwcc:registry=https://npm.pkg.github.com
   //npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}
   ```

4. 重新执行 `npm install` 生成新的 `package-lock.json`，随后用 `npm ci` 验证。CI 中将 `actions/setup-node` 的 `registry-url` 设为 `https://npm.pkg.github.com` 并注入 `NODE_AUTH_TOKEN`。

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
