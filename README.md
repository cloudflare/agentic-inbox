# Agentic Inbox

[简体中文](README.zh-CN.md) · [CI](https://github.com/satoru-labs/agentic-inbox/actions/workflows/ci.yml) · [Upstream](https://github.com/cloudflare/agentic-inbox)

Self-host webmail on Cloudflare. Read and send mail from your own domain, search conversations, manage attachments and review AI-written replies before sending. This independent fork of Cloudflare's Agentic Inbox updates the mail pipeline, AI integration and deployment process.

![Local inbox with a sample conversation, CSV attachment and assistant panel](demo_app.png)

## Try it locally

Use Node.js 26 and npm, the versions used by CI. No Cloudflare login, domain or API key is needed for the demo.

```sh
git clone https://github.com/satoru-labs/agentic-inbox.git
cd agentic-inbox
npm ci
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

In a second terminal in the project directory, run the following command.

```sh
npm run demo
```

Open [the local app](http://127.0.0.1:5173/) and select `me@example.com`. The demo feeds five synthetic messages into the local Email Routing handler and verifies the downloaded CSV. Try searching for `from:maya@example.org`, then open **Saturday open studio**. For another port, run `npm run demo -- 5174` with the same port as the dev server.

**Keep development on loopback.** Dev skips Access, uses local storage and disables remote AI by default. Missing Access secrets are expected in this mode. To try live inference after setting up the gateway and signing in with Wrangler, run `INBOX_REMOTE_AI=1 npm run dev -- --host 127.0.0.1`. This sends content to Workers AI and can incur charges.

## Changes in this fork

- **Mail delivery.** Use the SMTP envelope for inbound delivery, including Bcc. Compose, reply and forward wait for Cloudflare to accept the submission. A provider rejection leaves no false Sent copy. Acceptance alone does not establish final delivery.
- **Attachments.** Save and reopen drafts with attachments. Send the decoded file bytes and keep the same bytes in a private R2 bucket.
- **Assistant.** Use the Agents SDK, AI SDK 7 and Workers AI to search, summarize and draft from desktop or mobile. The primary model is [GLM-4.7-Flash](https://developers.cloudflare.com/workers-ai/models/glm-4.7-flash/) with Llama 4 Scout as fallback.
- **Deployment.** One local list supplies the mailbox addresses, accepted mail domains and outbound sender allowlist. The deployment script rejects example domains and checks the generated Worker settings before uploading.

### Who can access the mail?

Use one deployment per owner or trusted group. Every identity admitted by the shared Access application can operate **all mailboxes**. Separate SQLite-backed Durable Objects store each mailbox's data. They do not provide per-user authorization.

| Interface | Capabilities |
| --- | --- |
| Web client | Read, search, organize, draft and send. The Worker verifies the Access JWT in production. |
| Chat assistant | Read mail, mark it read, move it, create drafts and discard drafts. It has no send tool. |
| Automatic replies | Save an unsent draft only. No mailbox tools are available to the model in this step. |
| MCP at `/mcp` | Authenticated clients can also send mail and permanently delete messages. Connect only trusted clients that support your Access policy. |

**AI data handling.** Automatic drafting is on by default. In **Settings**, turn off **Draft replies automatically** before routing mail if you want manual use only. Eligible mail is saved before AI runs. Screening and draft review use the Workers AI binding directly. Generation uses AI Gateway with caching and payload collection disabled. Prompts may contain mail text and previous messages. Automated mail, bulk mail, long messages and uncertain screening results can skip drafting. The limit of 20 automatic attempts per mailbox per UTC day applies only to this feature.

## Deploy to Cloudflare

Use a Cloudflare-managed domain. Check [Email Service pricing](https://developers.cloudflare.com/email-service/platform/pricing/) and [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/) first. Sending to recipients outside your verified destinations requires Workers Paid. Usage beyond included allowances may incur charges.

### 1. Prepare the account and local files

```sh
npx wrangler login
npx wrangler whoami
cp .env.example .env.production.local
cp .secrets.example.json .secrets.local.json
```

Edit the two local copies. Both are ignored by Git. Keep their contents, the generated `build/` directory and deployment logs private.

| File | Key | Value |
| --- | --- | --- |
| `.env.production.local` | `INBOX_HOSTNAME` | Web hostname only, such as `mail.example.com`. Omit the scheme and path. |
| `.env.production.local` | `INBOX_ADDRESSES` | Mailboxes, such as `me@example.com,team@example.com`. Replace all example domains. |
| `.secrets.local.json` | `TEAM_DOMAIN` | Access team origin including `https://`. |
| `.secrets.local.json` | `POLICY_AUD` | Application Audience (AUD) tag from the Access application below. |

Check the Worker name, R2 bucket name and AI Gateway ID in [wrangler.jsonc](wrangler.jsonc). All three default to `agentic-inbox`. Use distinct names if the account already hosts another installation. Leave the sample address values in the tracked file. Vite replaces them at build time.

### 2. Protect the hostname

Create a [self-hosted Access application](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) for the whole hostname, including `/api`, `/agents` and `/mcp`. A single-owner setup can use these settings.

1. Enable [Cloudflare as the identity provider](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/cloudflare/) with **Restrict to account members**. Select only this provider for the application and turn on **Apply instant authentication**.
2. Create an Allow policy including only the owner's exact Cloudflare account email. Require the Cloudflare login method. Set the [application session](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/) to `720h` for 30 days and let the policy inherit that duration.
3. Fill in both Access values in the local secrets file. Keep `workers.dev` and preview URLs disabled. Bookmark your own hostname because intermediate sign-in URLs expire.

### 3. Configure storage, AI and sending

- Create a private R2 bucket with `npx wrangler r2 bucket create agentic-inbox` or reuse your existing inbox bucket. Keep the three Durable Object classes and migration tags when upgrading.
- Enable Workers AI. Create a dedicated authenticated [AI Gateway](https://developers.cloudflare.com/ai-gateway/configuration/manage-gateway/) matching `AI_GATEWAY`. Choose **Standard billing** (`postpaid` in the API), turn off payload logging and set cache TTL to zero.
- Configure [Email Sending](https://developers.cloudflare.com/email-service/get-started/send-emails/) for each sender domain. Verify DNS in the dashboard. Review existing mail providers before changing MX, SPF, DKIM or DMARC records.

### 4. Deploy, then enable incoming mail

```sh
npm run check
npm run deploy -- --secrets-file .secrets.local.json
```

The second command uploads the Worker and [Access secrets](https://developers.cloudflare.com/workers/configuration/secrets/). For later releases with unchanged secrets, use `npm run deploy`. Use the npm script to rebuild the generated configuration on every release.

Sign in at the custom hostname and open the configured mailboxes to initialize them. Set your drafting preferences. Enable [Email Routing](https://developers.cloudflare.com/email-service/get-started/route-emails/) and route each exact address to the Worker. Leave catch-all off.

## Verify and troubleshoot

- In a private window, check that the hostname and API require Access. For an invalid session, compare the team origin and AUD with the selected application. Keep the policy enabled while diagnosing.
- Send a controlled test to an address you own. Check receipt, threading, authentication results, attachment bytes and any unsent suggestion. Check the provider status before retrying a submission that may already have been accepted.
- For AI errors, check the gateway ID and billing mode on HTTP 402. Unified billing uses prepaid credits. On HTTP 410, verify model availability and update `AI_MODEL`. If chat works but no draft appears, check the mailbox setting, screening and daily limit.

## Contributing

Run `npm run check` for generated types, TypeScript, tests, the production build and a Wrangler dry run. Run `npm audit` for the current dependency report. [GitHub Actions](.github/workflows/ci.yml) also exercises local email delivery and attachment retrieval. CI needs no Cloudflare secrets and never deploys. Use synthetic messages in tests, screenshots and bug reports. Remove cookies, login URLs and account details from logs.

[Apache License 2.0](LICENSE) · [Attribution and changes](NOTICE)
