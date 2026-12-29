// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { routeAgentRequest } from "agents";
import { Hono } from "hono";
import { cors } from "hono/cors";
import {
	mcpAuth,
	isClerkAuthInfo,
	protectedResourceMetadataHandler,
	authorizationServerMetadataHandler,
	streamableHttpHandler,
} from "@clerk/mcp-tools/hono";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import { authenticateClerkRequest } from "./lib/clerk-auth";
import { authenticateMcpApiKey, MCP_SESSION_KEY_ID_HEADER } from "./lib/mcp-auth";
import { createRequestHandler, RouterContextProvider } from "react-router";
import { app as apiApp, receiveEmail } from "./index";
import { handleEmailMcpRequest } from "./mcp/stateless-handler";
import { createEmailMcpServer } from "./mcp/stateless-server";
import type { Env } from "./types";
import { runScheduledEmailNotifications } from "./lib/email-notifications";

export { MailboxDO } from "./durableObject";
export { EmailAgent } from "./agent";

type ClerkWorkerGlobals = typeof globalThis & {
	CLERK_SECRET_KEY?: string;
	CLERK_PUBLISHABLE_KEY?: string;
};

const clerkWorkerGlobals = globalThis as ClerkWorkerGlobals;

const requestHandler = createRequestHandler(
	() => import("virtual:react-router/server-build"),
	import.meta.env.MODE,
);

// Legacy API keys and Clerk OAuth both reach the same mailbox-scoped MCP tools.
// Clerk's middleware verifies OAuth signatures, expiry, issuer, and the exact resource audience.
const mcpHandler = handleEmailMcpRequest;

// Main app that wraps the API and adds React Router fallback
const app = new Hono<{ Bindings: Env }>();

// MCP clients make unauthenticated CORS preflights before OAuth or API-key requests.
app.use("/mcp", cors({
	origin: "*",
	allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
	allowHeaders: ["Authorization", "Content-Type", "Mcp-Protocol-Version", "Mcp-Session-Id", "Mcp-Method", "Mcp-Name"],
	exposeHeaders: ["WWW-Authenticate", "Mcp-Session-Id"],
}));

// Clerk replaces Cloudflare Access OTP as the application's authentication boundary.
// Keep the sign-in route and static assets public; protect every API, MCP, mailbox,
// and Agent WebSocket request with a verified Clerk session.
app.use("*", async (c, next) => {
	const pathname = new URL(c.req.url).pathname;
	const isPublicSignIn = pathname === "/sign-in" || pathname.startsWith("/sign-in/");
	const isPublicAsset =
		pathname.startsWith("/assets/") ||
		pathname.startsWith("/_build/") ||
		pathname.startsWith("/favicon") ||
		pathname === "/robots.txt" ||
		pathname === "/manifest.webmanifest";

	const isPublicMcpMetadata =
		pathname === "/.well-known/oauth-protected-resource/mcp" ||
		pathname === "/.well-known/oauth-authorization-server";

	if (isPublicSignIn || isPublicAsset || isPublicMcpMetadata) return next();

	const isMcpPath = pathname === "/mcp";
	if (isMcpPath) {
		// CORS preflights do not carry credentials.
		if (c.req.method === "OPTIONS") return new Response(null, { status: 204 });
		return next();
	}

	if (!c.env.CLERK_JWT_KEY || !c.env.CLERK_ALLOWED_EMAIL) {
		return c.text("Clerk authentication is not configured. Set CLERK_JWT_KEY and CLERK_ALLOWED_EMAIL.", 503);
	}

	const user = await authenticateClerkRequest(c.req.raw, c.env);
	if (!user) {
		const url = new URL(c.req.url);
		const isApiOrAgent =
			pathname.startsWith("/api/") ||
			pathname.startsWith("/agents/") ||
			c.req.header("Upgrade")?.toLowerCase() === "websocket";

		if (isApiOrAgent) {
			return c.json({ error: "Unauthorized. Sign in with your authorized Google account." }, 401);
		}

		const redirectUrl = new URL("/sign-in", url.origin);
		redirectUrl.searchParams.set("redirect_url", url.pathname + url.search);
		return c.redirect(redirectUrl.toString(), 302);
	}

	return next();
});


// Preserve existing aib_live_* credentials for non-OAuth MCP clients.
app.all("/mcp", async (c, next) => {
	const authorization = c.req.header("Authorization") || "";
	const isLegacyApiKey = /^Bearer\s+aib_live_[A-Za-z0-9_-]+$/i.test(authorization);
	if (!isLegacyApiKey) return next();

	const principal = await authenticateMcpApiKey(c.req.raw, c.env);
	if (!principal) return c.json({ error: "Unauthorized MCP API key." }, 401);
	const headers = new Headers(c.req.raw.headers);
	// Never trust a client-supplied internal principal header.
	headers.delete(MCP_SESSION_KEY_ID_HEADER);
	headers.set(MCP_SESSION_KEY_ID_HEADER, principal.keyId);
	return mcpHandler(new Request(c.req.raw, { headers }), c.env, c.executionCtx as ExecutionContext);
});

// OAuth path: Clerk challenges unauthenticated requests and verifies the signed,
// audience-bound access token before the Streamable HTTP transport sees the request.
app.all(
	"/mcp",
	(c, next) => mcpAuth({
		resourceUrl: c.env.MCP_RESOURCE_URL,
		requiredScopes: ["profile"],
		discoverable: false,
	})(c, next),
	(c) => {
		// Read the identity from Clerk's verified Hono middleware context and
		// pass it explicitly into the server factory. Do not depend on the MCP
		// SDK preserving AuthInfo object identity across adapter boundaries.
		const authInfo = (c as unknown as { get: (key: string) => unknown }).get("mcpAuth");
		const extra = authInfo && typeof authInfo === "object" && "extra" in authInfo
			? (authInfo as { extra?: { verifiedBy?: unknown; userId?: unknown } }).extra
			: undefined;
		const typedAuthInfo = authInfo as Parameters<typeof isClerkAuthInfo>[0];
		const oauthUserId = isClerkAuthInfo(typedAuthInfo)
			? typedAuthInfo.extra.userId
			: extra?.verifiedBy === "clerk" && typeof extra.userId === "string"
				? extra.userId
				: undefined;
		return streamableHttpHandler(
			() => createEmailMcpServer(c.env, c.req.raw, oauthUserId),
			WebStandardStreamableHTTPServerTransport,
		)(c);
	},
);

// Public OAuth discovery metadata. The resource URL must match the Clerk audience exactly.
app.on(["GET", "OPTIONS"], "/.well-known/oauth-protected-resource/mcp", (c) =>
	protectedResourceMetadataHandler({
		resourceUrl: c.env.MCP_RESOURCE_URL,
		requiredScopes: ["profile"],
	})(c),
);
app.on(["GET", "OPTIONS"], "/.well-known/oauth-authorization-server", (c) =>
	authorizationServerMetadataHandler()(c),
);

// MCP requests are handled directly by the authenticated middleware above.

// Mount the API routes
app.route("/", apiApp);

// Agent WebSocket routing - must be before React Router catch-all
app.all("/agents/*", async (c) => {
	const response = await routeAgentRequest(c.req.raw, c.env);
	if (response) return response;
	return c.text("Agent not found", 404);
});

// React Router catch-all: serves the SPA for all non-API routes
app.all("*", (c) => {
	// React Router v7 middleware runs before loaders with a RouterContextProvider.
	// In this runtime the Cloudflare bindings are not reliably exposed on that
	// middleware context, so seed Clerk's documented globalThis env fallback.
	// These values are constant for this Worker environment, not user-specific.
	clerkWorkerGlobals.CLERK_SECRET_KEY = c.env.CLERK_SECRET_KEY;
	clerkWorkerGlobals.CLERK_PUBLISHABLE_KEY = c.env.CLERK_PUBLISHABLE_KEY;

	return requestHandler(c.req.raw, new RouterContextProvider());
});

// Export the Hono app as the default export with an email handler
export default {
	fetch: app.fetch,
	async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
		ctx.waitUntil(runScheduledEmailNotifications(env).catch((error) => {
			console.error("Scheduled email notification run failed:", error);
		}));
	},
	async email(
		event: { raw: ReadableStream; rawSize: number },
		env: Env,
		ctx: ExecutionContext,
	) {
		try {
			await receiveEmail(event, env, ctx);
		} catch (e) {
			console.error("Failed to process incoming email:", (e as Error).message, (e as Error).stack);
			// Re-throw so Cloudflare's email routing can retry delivery or bounce the message.
			// Swallowing the error would silently drop the email.
			throw e;
		}
	},
};
