# Security policy

Live with ChiliChill 的 `hengshan-park` 仓库包含地图、日程、现地笔记、帖子、评论、媒体、举报、申诉与内容审核。身份、Passport 与 Step-Up 签发属于 `project-60` 仓库。本仓库只消费签名后的授权快照和 Step-Up 断言。

## 报告漏洞

本仓库仅通过 GitHub Private Vulnerability Reporting 接收漏洞报告：<https://github.com/livewithchilichill/hengshan-park/security/advisories/new>。本仓库不设备用安全邮箱，请勿在公开 Issue 中披露漏洞细节。

报告里写清影响的版本、复现条件和你观察到的结果。请附上最小请求样例。

报告和附件里不要放入：

- Cloudflare account id
- D1 `database_id` 或其他云资源标识
- 密钥、令牌、Cookie、私钥
- 本机绝对路径、用户名或未打码的环境文件

本地配置只使用全零占位的 `database_id`。真实 staging / production 标识留在仓库之外。官方地图母版不进入本仓库。

## 范围内

- 公开读、内容写、评论、媒体与 Live Photo
- 举报、申诉与审核队列
- 本地 Step-Up 消费与授权投影的拒绝路径
- 地图与日程的公开数据校验

## 暂不在本仓库处理

- 账号注册、会话、通行密钥与 Passport 图库
- 未公开的产品设想
- 缺少复现步骤的扫描器输出

收到报告后，维护者确认范围，修复默认分支，并在安全通告里说明影响版本。本仓库不设立奖金计划。
