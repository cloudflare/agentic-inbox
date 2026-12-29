import { createClerkClient } from "@clerk/backend";
import type { Env } from "../types";
import type { McpApiPrincipal } from "./mcp-auth";
import { ensureNeonSchema, getNeonDb } from "../db/neon-client";
import { MailboxRepository, normalizeMailboxId } from "../db/repositories/mailbox-repository";

type ClerkMcpUser = {
  id: string;
  primaryEmailAddressId: string | null;
  emailAddresses: Array<{
    id: string;
    emailAddress: string;
    verification?: { status?: string | null } | null;
  }>;
};

/** Only the verified primary email may authorize this personal mailbox workspace. */
export function isAllowedClerkMcpUser(user: ClerkMcpUser, allowedEmails: string): boolean {
  const primaryEmail = user.emailAddresses.find((address) => address.id === user.primaryEmailAddressId);
  if (!primaryEmail || primaryEmail.verification?.status !== "verified") return false;

  const allowlist = allowedEmails
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  return allowlist.includes(primaryEmail.emailAddress.trim().toLowerCase());
}

/**
 * Resolve a verified Clerk OAuth identity to mailbox email addresses.
 * MCP mailboxId arguments are email addresses (not Neon row UUIDs), so the
 * principal scope must use mailbox.email. Keeping the email here also ensures
 * isMailboxAuthorized and the mailbox Durable Object use the same identifier.
 */
export async function getMcpOAuthPrincipal(env: Env, userId: string): Promise<McpApiPrincipal | null> {
  if (!userId || !env.CLERK_SECRET_KEY || !env.CLERK_PUBLISHABLE_KEY || !env.CLERK_ALLOWED_EMAIL) {
    return null;
  }

  try {
    const clerk = createClerkClient({
      secretKey: env.CLERK_SECRET_KEY,
      publishableKey: env.CLERK_PUBLISHABLE_KEY,
    });
    const user = await clerk.users.getUser(userId);
    if (!isAllowedClerkMcpUser(user, env.CLERK_ALLOWED_EMAIL)) return null;

    await ensureNeonSchema(env);
    const mailboxes = await new MailboxRepository(getNeonDb(env)).listMailboxes();
    const mailboxIds = [...new Set(mailboxes
      .map((mailbox) => normalizeMailboxId(mailbox.email || mailbox.id))
      .filter(Boolean))];
    if (mailboxIds.length === 0) return null;

    return { keyId: `clerk:${user.id}`, mailboxIds };
  } catch (error) {
    console.error(
      "MCP OAuth principal lookup failed closed:",
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}
