import type { WorkerConfig } from "@cloudflare/vite-plugin";
import { z } from "zod";

const hostname = z.hostname().refine(name => name.includes(".") && !/^\d+(\.\d+){3}$/.test(name));

// Keep the custom domain, mailbox list and outbound binding in sync. No
// INBOX_* values are needed to develop, run CI or create a local preview.
export function deploymentConfig(env: Record<string, string | undefined>) {
	const host = env.INBOX_HOSTNAME?.trim().toLowerCase();
	const raw = env.INBOX_ADDRESSES;
	if (host === undefined && raw === undefined) return;
	if (!host || !raw || !hostname.safeParse(host).success) {
		throw new Error("Set INBOX_HOSTNAME (hostname only) and INBOX_ADDRESSES in .env.production.local.");
	}
	const addresses = [...new Set(raw.split(",").map(value => value.trim().toLowerCase()))];
	if (!addresses.every(address => z.email().safeParse(address).success)) {
		throw new Error("INBOX_ADDRESSES must be a comma-separated list of email addresses.");
	}
	const domains = [...new Set(addresses.map(address => address.split("@")[1]))];
	return {
		routes: [{ pattern: host, custom_domain: true }],
		vars: { DOMAINS: domains.join(","), EMAIL_ADDRESSES: addresses },
		send_email: [{ name: "EMAIL", allowed_sender_addresses: addresses }],
	} satisfies Partial<WorkerConfig>;
}

const exampleDomain = /(^|\.)(example\.(com|net|org)|example|invalid|localhost|test)$/;

// Check the artifact Wrangler is about to use, including the public defaults
// which are fine for a dry run but should never replace a live deployment.
export function checkDeployment(config: Partial<WorkerConfig>) {
	const route = config.routes?.[0];
	const addresses = config.vars?.EMAIL_ADDRESSES;
	const binding = config.send_email?.find(item => item.name === "EMAIL");
	if (!route || typeof route !== "object" || !route.custom_domain || config.routes?.length !== 1 ||
		exampleDomain.test(route.pattern) || !Array.isArray(addresses) || !addresses.length ||
		addresses.some(address => typeof address !== "string" || exampleDomain.test(address.split("@")[1]))) {
		throw new Error("Replace the examples in .env.production.local with your hostname and mailbox addresses before deploying.");
	}
	const expected = deploymentConfig({ INBOX_HOSTNAME: route.pattern, INBOX_ADDRESSES: addresses.join(",") })!;
	if (config.send_email?.length !== 1 || config.vars?.DOMAINS !== expected.vars.DOMAINS ||
		binding?.allowed_sender_addresses?.join(",") !== expected.vars.EMAIL_ADDRESSES.join(",")) {
		throw new Error("Mailbox domains and the EMAIL sender allowlist must match INBOX_ADDRESSES.");
	}
	if (config.workers_dev !== false || config.preview_urls !== false ||
		!["POLICY_AUD", "TEAM_DOMAIN"].every(key => config.secrets?.required?.includes(key))) {
		throw new Error("Keep preview URLs and workers.dev disabled and require both Cloudflare Access secrets.");
	}
}
