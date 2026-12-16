// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

export interface AutoExpandState {
	emailId: string | null;
	handled: boolean;
}

export const initialAutoExpandState: AutoExpandState = {
	emailId: null,
	handled: false,
};

export interface AutoExpandResult {
	state: AutoExpandState;
	expandLatest: boolean;
}

export function nextAutoExpand(
	state: AutoExpandState,
	emailId: string | undefined,
	messageCount: number,
): AutoExpandResult {
	if (!emailId) return { state, expandLatest: false };
	const selectionChanged = state.emailId !== emailId;
	const handled = selectionChanged ? false : state.handled;
	if (!handled && messageCount > 1) {
		return { state: { emailId, handled: true }, expandLatest: true };
	}
	return {
		state: selectionChanged ? { emailId, handled: false } : state,
		expandLatest: false,
	};
}
