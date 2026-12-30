# Agentic Inbox

[English](README.md) · [持续集成](https://github.com/satoru-labs/agentic-inbox/actions/workflows/ci.yml) · [上游项目](https://github.com/cloudflare/agentic-inbox)

在自己的 Cloudflare 账户里部署一个网页邮箱，用自有域名收发邮件、搜索会话、管理附件，让 AI 协助整理收件箱和起草回复。这个 fork 基于 Cloudflare 的 Agentic Inbox 独立维护，更新了邮件处理、AI 接入和部署流程。

![本地演示邮箱，包含示例会话、CSV 附件和助手侧栏](demo_app.png)

## 在本地体验

推荐使用与 CI 相同的 Node.js 26 和 npm。演示不需要 Cloudflare 账号、域名或 API 密钥。

```sh
git clone https://github.com/satoru-labs/agentic-inbox.git
cd agentic-inbox
npm ci
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

另开一个终端，进入同一项目目录，执行以下命令。

```sh
npm run demo
```

打开[本地页面](http://127.0.0.1:5173/)，选择 `me@example.com`。演示脚本通过本地 Email Routing 模拟器投递 5 封虚构邮件，并核对下载的 CSV 附件。可以搜索 `from:maya@example.org`，打开 **Saturday open studio** 查看效果。如果开发服务器用的是 5174 端口，改用 `npm run demo -- 5174`。

**开发服务器仅限本机访问。** 开发模式跳过 Access 身份校验，数据保存在本地，默认关闭远程 AI。此时看到缺少 Access 密钥的提示属于正常情况。配置好网关并登录 Wrangler 后，可用 `INBOX_REMOTE_AI=1 npm run dev -- --host 127.0.0.1` 体验真实推理。启用后会把相关内容发送给 Workers AI，可能产生费用。

## 这个 fork 改了什么

- **收发邮件**按 SMTP 信封收件人投递，支持密送。新邮件、回复和转发都等 Cloudflare 接受提交后才写入已发送。服务商接受提交后，最终投递结果仍要单独确认。
- **附件**随草稿保存，重新打开后可以继续编辑。发信时直接提交解码后的文件字节，避免收件人拿到重复编码的附件。附件保存在私有 R2 存储桶。
- **AI 助手**使用 Agents SDK、AI SDK 7 和 Workers AI，支持在桌面和手机上检索、总结和起草邮件。默认模型为 [GLM-4.7-Flash](https://developers.cloudflare.com/workers-ai/models/glm-4.7-flash/)，备用模型为 Llama 4 Scout。
- **部署配置**通过一份本地地址列表生成可用邮箱、收件域名和发件人白名单。部署脚本会检查最终的 Worker 配置，拦截示例域名和不匹配的发件设置。

### 哪些人可以看到邮件

建议每位所有者或互相信任的小组独立部署。每个邮箱有独立的 SQLite Durable Object，但授权由整个应用共享。**所有通过 Access 的身份都可以操作这个实例里的全部邮箱。**

| 入口 | 权限 |
| --- | --- |
| 网页邮箱 | 阅读、搜索、整理、写信和发信。生产环境由 Worker 验证 Access JWT。 |
| 网页聊天助手 | 读取、标记和移动邮件，创建或丢弃草稿。没有发信工具。 |
| 自动草稿 | 只保存待审核的回复。生成时模型不能调用邮箱工具。 |
| `/mcp` | 已通过认证的客户端还可以发信和永久删除邮件。只连接可信且支持 Access 认证的客户端。 |

**自动草稿默认开启。** 如果只想在主动提问时使用 AI，请在接入收件路由前，进入 **Settings**，取消 **Draft replies automatically** 并保存。系统先保存邮件，再尝试生成回复。筛查和草稿校对直接调用 Workers AI，生成请求通过 AI Gateway 并禁用缓存和请求内容采集。提示中可能包含正文及历史会话。自动通知、群发、过长或筛查结果不明确的邮件可能跳过起草。每个邮箱每天按 UTC 最多尝试 20 次，这个限制只适用于自动草稿。

## 部署到 Cloudflare

准备一个由 Cloudflare 托管的域名。先查看 [Email Service 价格](https://developers.cloudflare.com/email-service/platform/pricing/)和 [Workers AI 价格](https://developers.cloudflare.com/workers-ai/platform/pricing/)。向账户已验证地址以外的收件人发信需要 Workers Paid。超出套餐内用量可能产生额外费用。

### 1. 确认账户，准备本地配置

```sh
npx wrangler login
npx wrangler whoami
cp .env.example .env.production.local
cp .secrets.example.json .secrets.local.json
```

修改复制出的两份文件。Git 已忽略它们。请勿公开文件内容、生成的 `build/` 目录或未经处理的部署日志。

| 文件 | 字段 | 填写内容 |
| --- | --- | --- |
| `.env.production.local` | `INBOX_HOSTNAME` | 网页域名，如 `mail.example.com`，不带协议和路径。 |
| `.env.production.local` | `INBOX_ADDRESSES` | 收发地址，如 `me@example.com,team@example.com`，多个地址用英文逗号分隔。所有示例域名都要替换。 |
| `.secrets.local.json` | `TEAM_DOMAIN` | Access 团队地址，包含 `https://`。 |
| `.secrets.local.json` | `POLICY_AUD` | 下一步创建的 Access 应用所对应的 Application Audience (AUD) Tag。 |

在 [wrangler.jsonc](wrangler.jsonc) 中核对 Worker 名称、R2 存储桶名称和 AI Gateway ID，三者默认都是 `agentic-inbox`。如果同一账户已有其他实例，请区分资源名称。保留仓库里的示例邮箱，Vite 构建时会用本机配置替换。

### 2. 配置 Cloudflare 账号登录

为整个网页域名创建[自托管 Access 应用](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/)，覆盖网页、`/api`、`/agents` 和 `/mcp`。个人邮箱可按以下方式设置。

1. 启用 [Cloudflare 身份提供商](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/cloudflare/)，勾选 **Restrict to account members**。为邮箱应用仅选择该登录方式，打开 **Apply instant authentication**，直接跳转到 Cloudflare 账号登录。
2. 新建 Allow 策略，Include 仅填写所有者的 Cloudflare 账号邮箱，Require 指定 Cloudflare 登录方式。将[应用会话](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/)设为 `720h`，即 30 天，策略继承应用时长。
3. 把团队地址和应用 AUD 填入本地密钥文件。保持 `workers.dev` 和预览地址关闭。收藏自己的网页域名，中间登录链接会过期。

### 3. 准备存储、AI 和发信服务

- 用 `npx wrangler r2 bucket create agentic-inbox` 创建私有 R2 存储桶，已有实例沿用原存储桶。升级时保留三个 Durable Object 类名和迁移标记。
- 启用 Workers AI，创建与 `AI_GATEWAY` 同名、要求认证的专用 [AI Gateway](https://developers.cloudflare.com/ai-gateway/configuration/manage-gateway/)。Workers AI 计费选择 **Standard billing**，对应 API 的 `postpaid`。关闭请求内容日志，缓存 TTL 设为零。
- 为每个发件域名启用 [Email Sending](https://developers.cloudflare.com/email-service/get-started/send-emails/)，在控制台确认 DNS 验证完成。更改 MX、SPF、DKIM 或 DMARC 之前，先核对现有邮件服务，避免中断收发。

### 4. 部署并接入收件路由

```sh
npm run check
npm run deploy -- --secrets-file .secrets.local.json
```

第二条命令会同时上传 Worker 和 [Access 密钥](https://developers.cloudflare.com/workers/configuration/secrets/)。后续密钥不变时用 `npm run deploy` 即可。通过 npm 脚本发布可以确保每次都重新生成并校验配置。

登录自定义域名，打开配置好的邮箱，完成初始化并确认自动草稿偏好。启用 [Email Routing](https://developers.cloudflare.com/email-service/get-started/route-emails/)，为每个收件地址分别创建指向此 Worker 的精确规则，保持 catch-all 关闭。

## 验收与排查

- 用隐私窗口确认网页和 API 都要求 Access 登录。若提示登录无效，核对团队地址和应用 AUD，排查期间保持 Access 开启。
- 用自己控制的地址测试收发。检查会话归属、发件认证结果、附件内容以及是否生成待审核的回复。提交结果不明确时先查看服务商状态，以免重复发信。
- AI 返回 HTTP 402 时，检查网关 ID 和计费方式。Unified billing 使用单独的预付额度。HTTP 410 通常需要核对模型可用性并更新 `AI_MODEL`。如果聊天正常却没有自动草稿，检查邮箱开关、邮件筛查条件和当日次数。

## 参与开发

执行 `npm run check` 生成类型、运行 TypeScript 检查和测试、构建并执行 Wrangler 部署预演。用 `npm audit` 查看依赖审计结果。[GitHub Actions](.github/workflows/ci.yml) 还会验证本地邮件投递和附件读取。CI 无需 Cloudflare 密钥，不会部署。测试、截图和问题报告请使用虚构邮件，并从日志中移除 Cookie、登录链接和账户信息。

[Apache License 2.0](LICENSE) · [上游署名和修改说明](NOTICE)
