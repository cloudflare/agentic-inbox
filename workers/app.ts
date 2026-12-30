// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0
// Modified by the satoru-labs/agentic-inbox contributors.

import { getAgentByName, routeAgentRequest } from "agents";
import { Hono } from "hono";
import { jwtVerify, createRemoteJWKSet } from "jose";
import { createRequestHandler } from "react-router";
import { app as apiApp, receiveEmail } from "./index";
import { EmailMCP } from "./mcp";
import type { Env } from "./types";

export { MailboxDO } from "./durableObject";
export { EmailAgent } from "./agent";
export { EmailMCP } from "./mcp";

declare module "react-router" {
	export interface AppLoadContext {
		cloudflare: {
			env: Env;
			ctx: ExecutionContext;
		};
	}
}

const requestHandler = createRequestHandler(
	() => import("virtual:react-router/server-build"),
	import.meta.env.MODE,
);

function getAccessUrls(teamDomain: string) {
	const certsPath = "/cdn-cgi/access/certs";
	const teamUrl = new URL(teamDomain);
	const issuer = teamUrl.origin;
	const certsUrl = teamUrl.pathname.endsWith(certsPath)
		? teamUrl
		: new URL(certsPath, issuer);

	return { issuer, certsUrl };
}

// Main app that wraps the API and adds React Router fallback
const app = new Hono<{ Bindings: Env }>();
// Cache only Cloudflare's public signing keys, never a user's token or session.
let accessKeys: { issuer: string; jwks: ReturnType<typeof createRemoteJWKSet> } | undefined;

// Cloudflare Access JWT validation middleware (production only)
app.use("*", async (c, next) => {
	// Skip validation in development
	if (import.meta.env.DEV) {
		return next();
	}

	const origin = c.req.header("origin");
	if (origin && origin !== new URL(c.req.url).origin) return c.text("Origin not allowed", 403);
	const { POLICY_AUD, TEAM_DOMAIN } = c.env;

	// Fail closed in production if Access is not configured.
	if (!POLICY_AUD || !TEAM_DOMAIN) {
		return c.text(
			"Cloudflare Access must be configured in production. Set POLICY_AUD and TEAM_DOMAIN.",
			500,
		);
	}

	const token = c.req.header("cf-access-jwt-assertion");
	if (!token) {
		return c.text("Missing required CF Access JWT", 403);
	}

	try {
		const { issuer, certsUrl } = getAccessUrls(TEAM_DOMAIN);
		if (accessKeys?.issuer !== issuer) {
			accessKeys = { issuer, jwks: createRemoteJWKSet(certsUrl) };
		}
		await jwtVerify(token, accessKeys.jwks, {
			issuer, audience: POLICY_AUD, algorithms: ["RS256"], requiredClaims: ["exp"],
		});
	} catch {
		return c.text("Invalid or expired Access token", 403);
	}

	// Authorization model note: once a teammate passes the shared Cloudflare
	// Access policy, they can access all mailboxes in this app by design.
	await next();
	if (c.res.status !== 101) c.header("Cache-Control", "private, no-store");
});

// MCP server endpoint — used by AI coding tools (ProtoAgent, Claude Code, Cursor, etc.)
// Must be before API routes and React Router catch-all
const mcpHandler = EmailMCP.serve("/mcp", { binding: "EMAIL_MCP" });
app.all("/mcp", async (c) => {
	return mcpHandler.fetch(c.req.raw, c.env, c.executionCtx as ExecutionContext);
});
app.all("/mcp/*", async (c) => {
	return mcpHandler.fetch(c.req.raw, c.env, c.executionCtx as ExecutionContext);
});

// Mount the API routes
app.route("/", apiApp);

// Agent WebSocket routing - must be before React Router catch-all
app.all("/agents/*", async (c) => {
	const match = /^\/agents\/email-agent\/([^/]+)/.exec(c.req.path);
	if (!match) return c.text("Agent not found", 404);
	const rawName = match[1];
	const mailboxId = rawName.replace(/%40/gi, "@");
	if (!(await c.env.BUCKET.head(`mailboxes/${mailboxId}.json`))) return c.text("Mailbox not found", 404);
	const request = rawName === mailboxId ? c.req.raw
		: new Request(c.req.url.replace(rawName, mailboxId), c.req.raw);
	const response = await routeAgentRequest(request, { EMAIL_AGENT: c.env.EMAIL_AGENT });
	if (response) return response;
	return c.text("Agent not found", 404);
});

// React Router catch-all: serves the SPA for all non-API routes
app.all("*", (c) => {
	return requestHandler(c.req.raw, {
		cloudflare: { env: c.env, ctx: c.executionCtx as ExecutionContext },
	});
});

// Export the Hono app as the default export with an email handler
export default {
	fetch: app.fetch,
	async email(event: ForwardableEmailMessage, env: Env, ctx: ExecutionContext) {
		const incoming = await receiveEmail(event, env);
		if (!incoming || !env.AI) return;
		// Delivery is durable before AI starts. A model outage must not cause a bounce.
		ctx.waitUntil((async () => {
			const agent = await getAgentByName(env.EMAIL_AGENT, incoming.mailboxId);
			await agent.handleNewEmail(incoming.emailId);
		})().catch(() => console.error("Automatic draft failed. The email was stored.")));
	},
};
