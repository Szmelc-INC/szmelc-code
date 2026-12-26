// Tool output eviction: once the context passes a high-water mark, old tool results are replaced in
// one batch with stubs naming the call, so the model can run it again if it needs the output.
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ToolCall } from "@earendil-works/pi-ai";
import { estimateTokens } from "../../core/compaction/index.ts";
import type { ContextEditEntryDraft } from "../../core/extensions/types.ts";
import type { ProjectedSessionEntry } from "../../core/session-manager.ts";
import { describeToolCall } from "./ledger.ts";

/** Context edits that stub old tool results, or none while the context is below the high-water mark. */
export function planEvictions(entries: ProjectedSessionEntry[], contextWindow: number): ContextEditEntryDraft[] {
	const tokens = entries.map((entry) => entry.messages.reduce((sum, message) => sum + estimateTokens(message), 0));
	if (tokens.reduce((sum, value) => sum + value, 0) <= contextWindow * HIGH_WATER_SHARE) return [];

	// Results inside the fresh tail stay; everything older is stubbed at once. A batch changes the context
	// from its first edit onward, which a recurrent model rescans; batching keeps that as rare as possible.
	let tail = 0;
	let boundary = entries.length;
	while (boundary > 0 && tail < contextWindow * FRESH_TAIL_SHARE) {
		boundary--;
		tail += tokens[boundary];
	}

	const calls = new Map<string, ToolCall>();
	const edits: ContextEditEntryDraft[] = [];
	for (const entry of entries.slice(0, boundary)) {
		for (const message of entry.messages) collectCalls(message, calls);
		const [message] = entry.messages;
		if (entry.sourceEntry.type !== "message" || entry.messages.length !== 1 || message.role !== "toolResult")
			continue;
		const text = message.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
		const images = message.content.length - message.content.filter((part) => part.type === "text").length;
		if (text.startsWith(EVICTED_PREFIX) || (text.length < MIN_EVICTED_CHARS && images === 0)) continue;
		const call = describeToolCall(message.toolName, calls.get(message.toolCallId)?.arguments);
		const size = `${text.length} characters in ${text.split("\n").length} lines${images > 0 ? ` and ${images} images` : ""}`;
		edits.push({
			type: "context_edit",
			targetId: entry.sourceEntry.id,
			replacement: {
				content: [
					{ type: "text", text: `${EVICTED_PREFIX}: ${call} returned ${size}. Run it again if you need it.]` },
				],
			},
		});
	}
	return edits;
}

/** The start of every stub, which marks a result as evicted. */
export const EVICTED_PREFIX = "[szmelc-code: tool output evicted";

// Eviction starts above this share of the window, below the compaction threshold so it delays compaction.
const HIGH_WATER_SHARE = 0.6;
// This share of the window, counted from the newest message back, keeps its tool results.
const FRESH_TAIL_SHARE = 0.25;
// A stub is about 200 characters; replacing shorter results saves too little to change the context.
const MIN_EVICTED_CHARS = 1000;

function collectCalls(message: AgentMessage, calls: Map<string, ToolCall>): void {
	if (message.role !== "assistant") return;
	for (const part of message.content) {
		if (part.type === "toolCall") calls.set(part.id, part);
	}
}
