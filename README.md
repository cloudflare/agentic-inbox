# Agentic Inbox

[简体中文](README.zh-CN.md)

I forked [Cloudflare’s Agentic Inbox](https://github.com/cloudflare/agentic-inbox/tree/48039bb6785af34e592c2966f87cde2b255c4c80) to host email on my own domain and get the AI assistant working again.

## What I changed

- Restored **AI chat and reply drafts** on Workers AI by switching from Kimi K2.5 to GLM-4.7-Flash, with Llama 4 Scout as a fallback.
- Moved **automatic drafting** to a background task that runs after mail is saved. You can turn it off per mailbox. You decide which drafts to send.
- Fixed **missing Bcc messages** by routing mail to the SMTP envelope recipient.
- Fixed a bug that put rejected messages in **Sent**. New messages, replies, and forwards appear there only after Cloudflare accepts them.
- Fixed **attachment corruption** caused by double Base64 encoding. Drafts now retain attachments between edits.
- Made the AI and MCP panels available **on mobile**. The inbox and favicon now follow the system theme.
- Added request origin checks. **Cloudflare Access** tokens must now include an expiration time and an RS256 signature.
- Added **deployment checks** that block example domains and mismatched sender settings.
- Added a [local demo mailbox](scripts/demo.ts) and [CI tests](.github/workflows/ci.yml) for delivery, attachments, AI drafts, and deployment settings.

[Apache 2.0](LICENSE) · [Attribution](NOTICE)
