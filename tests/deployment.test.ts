import assert from "node:assert/strict";
import test from "node:test";
import { checkDeployment, deploymentConfig } from "../scripts/deployment";

const options = {
	INBOX_HOSTNAME: "Mail.Example.Org",
	INBOX_ADDRESSES: "First@example.org, second@example.org, other@example.net, first@example.org",
};
const baseline = {
	workers_dev: false,
	preview_urls: false,
	secrets: { required: ["TEAM_DOMAIN", "POLICY_AUD"] },
};

test("a clean checkout builds without private configuration and cannot deploy the sample", () => {
	assert.equal(deploymentConfig({}), undefined);
	assert.throws(() => checkDeployment(baseline), /Replace the examples/);
	assert.throws(() => checkDeployment({ ...baseline, ...deploymentConfig(options) }), /Replace the examples/);
});

test("a single address list configures routing domains, mailbox creation and allowed senders", () => {
	const config = deploymentConfig(options)!;
	assert.deepEqual(config.routes, [{ pattern: "mail.example.org", custom_domain: true }]);
	assert.equal(config.vars.DOMAINS, "example.org,example.net");
	assert.deepEqual(config.vars.EMAIL_ADDRESSES, ["first@example.org", "second@example.org", "other@example.net"]);
	assert.deepEqual(config.send_email, [{ name: "EMAIL", allowed_sender_addresses: config.vars.EMAIL_ADDRESSES }]);
});

test("incomplete and malformed production settings stop the build", () => {
	for (const overrides of [
		{ INBOX_HOSTNAME: undefined }, { INBOX_ADDRESSES: undefined },
		{ INBOX_HOSTNAME: "https://mail.example.org/" }, { INBOX_HOSTNAME: "127.0.0.1" },
		{ INBOX_ADDRESSES: "" }, { INBOX_ADDRESSES: "me@example.org," },
		{ INBOX_ADDRESSES: "me@example.org, not an address" },
	]) assert.throws(() => deploymentConfig({ ...options, ...overrides }), /INBOX_/);
});

test("deployment checks enforce Access, private endpoints and consistent senders", () => {
	// Synthetic names only. These checks do not perform DNS lookups or send mail.
	const config = {
		...baseline,
		...deploymentConfig({ INBOX_HOSTNAME: "mail.inbox-fixture.dev", INBOX_ADDRESSES: "owner@inbox-fixture.dev" })!,
	};
	assert.doesNotThrow(() => checkDeployment(config));
	assert.throws(() => checkDeployment({ ...config, workers_dev: true }), /disabled/);
	assert.throws(() => checkDeployment({ ...config, preview_urls: true }), /disabled/);
	assert.throws(() => checkDeployment({ ...config, secrets: { required: ["TEAM_DOMAIN"] } }), /Access/);
	assert.throws(() => checkDeployment({ ...config, send_email: [] }), /allowlist/);
	assert.throws(() => checkDeployment({ ...config, send_email: [...config.send_email, ...config.send_email] }), /allowlist/);
});
