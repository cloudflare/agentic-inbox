// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	initialAutoExpandState,
	nextAutoExpand,
	type AutoExpandState,
} from "../app/lib/thread-expansion.ts";

function run(
	events: Array<{ emailId: string | undefined; messageCount: number }>,
): boolean[] {
	let state: AutoExpandState = initialAutoExpandState;
	const expandedStates: boolean[] = [];
	for (const event of events) {
		const result = nextAutoExpand(state, event.emailId, event.messageCount);
		state = result.state;
		expandedStates.push(result.expandLatest);
	}
	return expandedStates;
}

describe("thread auto-expand", () => {
	it("expands the newest message once when replies arrive after the single email", () => {
		assert.deepEqual(
			run([
				{ emailId: "email-1", messageCount: 1 },
				{ emailId: "email-1", messageCount: 2 },
			]),
			[false, true],
		);
	});

	it("does not re-expand on background refetch or new arrivals", () => {
		assert.deepEqual(
			run([
				{ emailId: "email-1", messageCount: 1 },
				{ emailId: "email-1", messageCount: 2 },
				{ emailId: "email-1", messageCount: 2 },
				{ emailId: "email-1", messageCount: 3 },
			]),
			[false, true, false, false],
		);
	});

	it("handles each selection independently", () => {
		assert.deepEqual(
			run([
				{ emailId: "email-1", messageCount: 2 },
				{ emailId: "email-2", messageCount: 1 },
				{ emailId: "email-2", messageCount: 2 },
				{ emailId: "email-1", messageCount: 2 },
			]),
			[true, false, true, true],
		);
	});

	it("ignores missing selections", () => {
		assert.deepEqual(run([{ emailId: undefined, messageCount: 0 }]), [false]);
	});
});
