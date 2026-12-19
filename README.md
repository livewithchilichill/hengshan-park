# Live with ChiliChill — hengshan-park

`hengshan-park` 是 Live with ChiliChill（Lw/CC）的私有第一站仓库：公演地图、日程、现地笔记、帖子、评论、媒体与 Live Photo、举报申诉、内容审核，以及第一站运营控制台模块。身份、Passport、Step-Up 签发和共享 `@lwcc/*` 包属于私有仓库 `livewithchilichill/project-60`。

软件许可证为私有库占位，尚待发布审查决定。

## 目录

| 目录 | 职责 |
| --- | --- |
| `web/` | 地图主站与现地笔记独立站；保留派生几何 `public/data/china-approved.geojson`、`schedule.json`、`map-manifest.json`、字体 OFL 1.1 文本与 GeoNames CC BY 4.0 署名 |
| `api/` | 公开读、内容写、评论、举报、申诉、审核、媒体、Live Photo、内容安全与本站 Step-Up 消费；包含 `0001_community_baseline.sql` |
| `console/` | `@lwcc/hengshan-park-console` 第一站运营模块 |
| `scripts/` | 派生几何/日程校验、Web 资源校验、仓库边界、schema 耦合与迁移基线预检 |
| `docs/` | 领域文档 |

五个官方地图母版与栅格预览（EPS/JPG）不进入本仓。按 G0 决议，派生几何 `china-approved.geojson` 随本私有仓保留；地图校验使用 `--derived-only`，只验证派生几何与记录的来源哈希，不读取本地母版。`--derived-only` 通过不代表派生图已经取得审图批准。

## 消费 `project-60` 的六个 `@lwcc/*` 共享包

本仓只消费来自 `livewithchilichill/project-60` 的 `@lwcc/contracts`、`@lwcc/browser-ports`、`@lwcc/identity-protocol`、`@lwcc/edge-core`、`@lwcc/ui`、`@lwcc/console-sdk`。各 workspace 的 `package.json` 将版本固定为 `0.1.0`。支持两种交付方式：

### 离线 `.tgz` 包目录（本次本地干跑与 CI 模式）

根 `package.json` 的 `dependencies` 以相对路径 `file:../.packed-lwcc/lwcc-*-0.1.0.tgz` 指向仓库同级的离线包目录，不含任何本机绝对路径。生成与安装步骤：

1. 在 `project-60` 树内执行 `npm ci && npm run pack:packages`，生成六个 `lwcc-*.tgz` 到其同级的 `.packed-lwcc/`。
2. 确认本仓位于 `project-60` 同级的 `hengshan-park/`，使 `../.packed-lwcc/` 可被六个相对路径解析。
3. 在本仓根目录执行 `npm ci`。

`.github/workflows/ci.yml` 通过只读 GitHub App 临时令牌从私有的 `livewithchilichill/project-60` 检出源码，并用其 `scripts/pack-packages.mjs` 在 `../.packed-lwcc/` 生成同样六个包；需要配置 `LWCC_PROJECT60_APP_CLIENT_ID` variable 与 `LWCC_PROJECT60_APP_PRIVATE_KEY` secret（App 仅授予 `livewithchilichill/project-60` 的 `Contents: Read-only` 权限）。离线目录中必须恰好存在六个 `lwcc-*.tgz`。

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
npm run test
npm run build
```

- `npm run check`：仓库边界、schema 耦合、迁移基线预检、地图 `--derived-only` 自检、各 workspace 类型检查/单测（含日程校验与 Web 测试）。
- `npm run test`：地图校验与日程管理脚本单测。
- `npm run build`：Worker 与 Web 构建，并用 `scripts/check-web-assets.mjs` 复核输出字节与资源预算。

本地仅使用全零占位 `database_id`；真实 staging/production 资源 ID 与密钥由仓库之外的部署覆盖注入。漏洞报告方式见 [SECURITY.md](SECURITY.md)。
