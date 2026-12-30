// The work ledger: the goal, the user's instructions, evidence of finished work and failed approaches.
// Each compaction folds the dropped messages into it and the rendered ledger becomes the summary, so no
// model rewrites the history and nothing learned is lost in a later fold.
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ToolCall, ToolResultMessage } from "@earendil-works/pi-ai";
import type { SessionEntry } from "../../core/session-manager.ts";

/** Ledger state, stored as the `details` of each ledger compaction entry. */
export interface Ledger {
	kind: typeof LEDGER_KIND;
	/** The user's first message on the branch, verbatim. */
	goal: string;
	/** The summary of a compaction made before the ledger took over, kept verbatim. */
	earlierSummary?: string;
	/** Later user messages, oldest first. */
	instructions: string[];
	/** Changed files, passing checks, and commits. */
	done: string[];
	/** Failing checks with the files changed before them. Append-only. */
	failed: string[];
	/** The agent's last message before the cut. */
	lastWords: string;
	/** Ledger compactions in a row with no new changed file, no passing check or commit, and no user message. */
	idleCompactions: number;
}

/** What one compaction folds into the ledger. */
export interface LedgerFold {
	/** Every entry on the branch, including entries before earlier compactions. */
	branchEntries: SessionEntry[];
	/** The messages this compaction drops from context. */
	messages: AgentMessage[];
	/** The summary of the previous compaction, if any. */
	previousSummary: string | undefined;
	/** Instructions given to a manual /compact. */
	note: string | undefined;
}

export const LEDGER_KIND = "szmelc-ledger";

/** The ledger after folding in one compaction: the previous ledger extended, never rewritten. */
export function foldLedger(fold: LedgerFold): Ledger {
	const previous = findLedger(fold.branchEntries);
	const goal = previous?.goal ?? firstUserText(fold.branchEntries);
	const instructions = [...(previous?.instructions ?? [])];
	const done = [...(previous?.done ?? [])];
	const failed = [...(previous?.failed ?? [])];
	// Compaction folds model-visible messages, where eviction may have stubbed a failing check's output.
	const rawResults = toolResultsById(fold.branchEntries);
	let progressed = userSpokeSinceCompaction(fold.branchEntries);
	let lastWords = previous?.lastWords ?? "";

	const calls = new Map<string, ToolCall>();
	let changedSinceCheck: string[] = [];
	for (const message of fold.messages) {
		if (message.role === "user") {
			const text = messageText(message.content);
			if (text && text !== goal) instructions.push(clip(text, INSTRUCTION_CHARS));
		} else if (message.role === "assistant") {
			for (const part of message.content) {
				if (part.type === "toolCall") calls.set(part.id, part);
			}
			const text = messageText(message.content);
			if (text) lastWords = clip(text, LAST_WORDS_CHARS);
		} else if (message.role === "toolResult") {
			const call = calls.get(message.toolCallId);
			const changed = changedPath(message, call);
			if (changed) {
				progressed = addOnce(done, `changed ${changed}`) || progressed;
				if (!changedSinceCheck.includes(changed)) changedSinceCheck.push(changed);
				continue;
			}
			const check = checkCommand(message, call);
			if (!check) continue;
			if (message.isError) {
				const after = changedSinceCheck.length > 0 ? ` (after changing ${changedSinceCheck.join(", ")})` : "";
				const output = messageText((rawResults.get(message.toolCallId) ?? message).content);
				addOnce(failed, `\`${check}\` failed${after}: ${errorLine(output)}`);
			} else {
				// A passing check is progress even when it passed before: the agent keeps a green build.
				progressed = true;
				addOnce(done, /\bgit commit\b/.test(check) ? `committed: \`${check}\`` : `passed: \`${check}\``);
			}
			changedSinceCheck = [];
		}
	}
	if (fold.note) instructions.push(clip(`(note for this compaction) ${fold.note}`, INSTRUCTION_CHARS));

	return {
		kind: LEDGER_KIND,
		goal,
		earlierSummary: previous ? previous.earlierSummary : fold.previousSummary,
		instructions,
		done,
		failed,
		lastWords,
		idleCompactions: progressed ? 0 : (previous?.idleCompactions ?? 0) + 1,
	};
}

/** The ledger of the latest compaction on the branch, if a ledger made it. */
export function findLedger(branchEntries: SessionEntry[]): Ledger | undefined {
	for (let i = branchEntries.length - 1; i >= 0; i--) {
		const entry = branchEntries[i];
		if (entry.type === "compaction") return isLedger(entry.details) ? entry.details : undefined;
	}
	return undefined;
}

/** Whether compaction details read from a session file are a ledger. */
export function isLedger(details: unknown): details is Ledger {
	return typeof details === "object" && details !== null && (details as { kind?: unknown }).kind === LEDGER_KIND;
}

/** The ledger as the compaction summary the model reads. */
export function renderLedger(ledger: Ledger): string {
	const sections = [
		"# Work ledger",
		"szmelc-code rebuilt this from the session record. It replaces the conversation before this point.",
		`## Goal (the user's first message, verbatim)\n\n${ledger.goal || "(none)"}`,
	];
	if (ledger.earlierSummary) sections.push(`## Earlier summary\n\n${ledger.earlierSummary}`);
	if (ledger.instructions.length > 0) {
		sections.push(
			`## Later user messages (oldest first)\n\n${renderList(ledger.instructions, SHOWN_INSTRUCTIONS, "")}`,
		);
	}
	sections.push(`## Done\n\n${renderList(ledger.done, SHOWN_DONE, "(nothing recorded yet)")}`);
	sections.push(
		"## Failed approaches\n\nDo not repeat these unless something changed that explains the failure.\n\n" +
			renderList(ledger.failed, SHOWN_FAILED, "(none recorded)"),
	);
	if (ledger.lastWords) sections.push(`## Where work stopped (the agent's last message)\n\n${ledger.lastWords}`);
	return sections.join("\n\n");
}

/** A short description of a tool call: `$ command` for shells, `name(arguments)` otherwise. */
export function describeToolCall(toolName: string, args: Record<string, unknown> | undefined): string {
	const command = args?.command;
	if (typeof command === "string") return `$ ${clip(firstLine(command), CALL_CHARS)}`;
	return `${toolName}(${clip(JSON.stringify(args ?? {}), CALL_CHARS)})`;
}

const INSTRUCTION_CHARS = 600;
const LAST_WORDS_CHARS = 1500;
const CALL_CHARS = 200;
const ERROR_CHARS = 200;
// The ledger keeps every item; the summary shows the newest ones. On a 32k window the fitted budgets
// leave about 10k tokens for the system prompt and this summary, and a larger summary compacts every turn.
const SHOWN_INSTRUCTIONS = 8;
const SHOWN_DONE = 40;
const SHOWN_FAILED = 20;

function firstUserText(entries: SessionEntry[]): string {
	for (const entry of entries) {
		if (entry.type === "message" && entry.message.role === "user") return messageText(entry.message.content);
	}
	return "";
}

function toolResultsById(entries: SessionEntry[]): Map<string, ToolResultMessage> {
	const results = new Map<string, ToolResultMessage>();
	for (const entry of entries) {
		if (entry.type === "message" && entry.message.role === "toolResult") {
			results.set(entry.message.toolCallId, entry.message);
		}
	}
	return results;
}

function userSpokeSinceCompaction(entries: SessionEntry[]): boolean {
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if (entry.type === "compaction") return false;
		if (entry.type === "message" && entry.message.role === "user") return true;
	}
	return false;
}

function messageText(content: string | readonly { type: string; text?: string }[]): string {
	if (typeof content === "string") return content.trim();
	return content
		.flatMap((part) => (part.type === "text" && part.text ? [part.text] : []))
		.join("\n")
		.trim();
}

// File tools of the default and the Claude Code profiles.
const FILE_TOOLS = new Set(["edit", "write", "multiedit", "notebookedit"]);

function changedPath(result: ToolResultMessage, call: ToolCall | undefined): string | undefined {
	if (result.isError || !FILE_TOOLS.has(result.toolName.toLowerCase())) return undefined;
	const path = call?.arguments.path ?? call?.arguments.file_path ?? call?.arguments.notebook_path;
	return typeof path === "string" ? path : undefined;
}

// Shell commands whose result is evidence: tests, builds, type checks, linters, commits.
const CHECK_COMMAND =
	/\b(test|tests|vitest|jest|pytest|mocha|tsc|lint|check|build|make|cargo|gradle|mvn|ctest|go (test|build|vet))\b|\bgit commit\b/;

function checkCommand(result: ToolResultMessage, call: ToolCall | undefined): string | undefined {
	const command = call?.arguments.command;
	if (typeof command !== "string" || result.toolName.toLowerCase() !== "bash") return undefined;
	const line = firstLine(command);
	if (READERS.has(line.split(/\s+/, 1)[0]) || !CHECK_COMMAND.test(line)) return undefined;
	return clip(line, CALL_CHARS);
}

// Commands that only read files: `cat tests/x.ts` names a test but proves nothing.
const READERS = new Set(["cat", "less", "head", "tail", "grep", "rg", "ls", "find", "sed", "echo", "wc"]);

const ERROR_HINT = /error|fail|assert|expected|exception|panic|not found|cannot/i;

function errorLine(output: string): string {
	const lines = output
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
	return clip(lines.find((line) => ERROR_HINT.test(line)) ?? lines.at(-1) ?? "(no output)", ERROR_CHARS);
}

function renderList(items: string[], shown: number, empty: string): string {
	if (items.length === 0) return empty;
	const hidden = items.length - shown;
	const lines = items.slice(-shown).map((item) => `- ${item}`);
	return hidden > 0 ? [`- (${hidden} older items not shown)`, ...lines].join("\n") : lines.join("\n");
}

function addOnce(items: string[], item: string): boolean {
	if (items.includes(item)) return false;
	items.push(item);
	return true;
}

function firstLine(text: string): string {
	return text.trim().split("\n", 1)[0];
}

function clip(text: string, max: number): string {
	return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}
