import type { UIMessage } from "ai";

// Static tools use tool-<name>. Dynamic tool parts carry the name separately.
export function toolState(part: UIMessage["parts"][number]) {
	const name = part.type === "dynamic-tool" ? part.toolName
		: part.type.startsWith("tool-") ? part.type.slice(5) : undefined;
	if (!name || !("state" in part)) return null;
	const output = "output" in part && part.output && typeof part.output === "object" ? part.output : null;
	const failed = part.state === "output-error" || part.state === "output-denied" || !!(output && "error" in output);
	const complete = part.state === "output-available" && !failed;
	const draftId = complete && (name === "draft_reply" || name === "draft_email") &&
		output && "status" in output && output.status === "draft_saved" &&
		"draftId" in output && typeof output.draftId === "string" ? output.draftId : undefined;
	return { name, failed, complete, draftId };
}
