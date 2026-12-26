// Rolling compaction: once the context passes a threshold, the oldest raw span of history is replaced by a
// one-liner that a small model writes in the background, so a long local run keeps a lean context without
// one big compaction. Every line is also appended to the session memory file (append-only, one line each),
// which comes back into context after a full compaction or a new session.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent, ToolCall } from "@earendil-works/pi-ai";
import { estimateTokens } from "../../core/compaction/index.ts";
import type { ContextEditEntryDraft } from "../../core/extensions/types.ts";
import type { ProjectedSessionEntry, SessionEntry } from "../../core/session-manager.ts";
import { SETTINGS_DEFAULTS } from "../../core/settings-defaults.ts";
import type { Settings } from "../../core/settings-manager.ts";
import { describeToolCall } from "./ledger.ts";

/** One size step: above `at` context tokens, `span` tokens of the oldest raw history become one line of `words`. */
export interface RollingTier {
	name: "short" | "long";
	at: number;
	span: number;
	words: number;
}

export interface RollingConfig {
	enabled: boolean;
	/** "same" (the session's model), "none" (no model, extractive lines), or "provider/modelId". */
	model: string;
	/** Ascending by `at`; the highest tier the context has passed applies. */
	tiers: RollingTier[];
	keepRecentTokens: number;
	/** Memory file path; empty = next to the session file. `{session}` expands to the session id. */
	memoryFile: string;
	reinject: boolean;
	reinjectMaxTokens: number;
	timeoutMs: number;
}

/** Settings with defaults filled in. */
export function resolveRollingConfig(settings: Pick<Settings, "rollingCompaction">): RollingConfig {
	const d = SETTINGS_DEFAULTS.rollingCompaction;
	const s = settings.rollingCompaction ?? {};
	const tiers: RollingTier[] = [
		{
			name: "short",
			at: s.shortAt ?? d.shortAt,
			span: s.shortSpan ?? d.shortSpan,
			words: s.shortWords ?? d.shortWords,
		},
		{ name: "long", at: s.longAt ?? d.longAt, span: s.longSpan ?? d.longSpan, words: s.longWords ?? d.longWords },
	];
	return {
		enabled: s.enabled ?? d.enabled,
		model: s.model?.trim() || d.model,
		tiers: tiers.filter((tier) => tier.at > 0 && tier.span > 0).sort((a, b) => a.at - b.at),
		keepRecentTokens: s.keepRecentTokens ?? d.keepRecentTokens,
		memoryFile: s.memoryFile ?? d.memoryFile,
		reinject: s.reinject ?? d.reinject,
		reinjectMaxTokens: s.reinjectMaxTokens ?? d.reinjectMaxTokens,
		timeoutMs: s.timeoutMs ?? d.timeoutMs,
	};
}

/** Marks the block of memory lines inside the holder entry. */
export const ROLLING_PREFIX =
	"[szmelc-code rolling memory: earlier history, one line per compacted span, oldest first]";
/** The start of the custom message that brings the memory file back after a full compaction or a new session. */
export const MEMORY_PREFIX = "[szmelc-code session memory: what happened before this point, oldest first]";
export const MEMORY_MESSAGE_TYPE = "rolling-memory";

/** The oldest raw span to compact now, and where its line goes. */
export interface RollingSpan {
	tier: RollingTier;
	/** Entries of the span that contribute context, oldest first. */
	entryIds: string[];
	/** Entry that holds the memory block: an existing holder, the first user message, or the span's first entry. */
	holderId: string;
	/** The holder's own content that stays in front of the block (the first user message), if any. */
	holderBase: Array<TextContent | ImageContent> | undefined;
	/** Lines already in the holder. */
	holderLines: string[];
	/** Whether the holder is part of the span (its own content gets summarized and replaced). */
	holderInSpan: boolean;
	messages: AgentMessage[];
	tokens: number;
	contextTokens: number;
}

/** Estimated tokens of the model-visible conversation (system prompt and tools not included). */
export function contextTokens(entries: ProjectedSessionEntry[]): number {
	return entries.reduce((sum, entry) => sum + entryTokens(entry), 0);
}

function entryTokens(entry: ProjectedSessionEntry): number {
	return entry.messages.reduce((sum, message) => sum + estimateTokens(message), 0);
}

/** Entries whose content a context edit may replace or omit. */
function isEditable(entry: SessionEntry): boolean {
	if (entry.type === "custom_message") return true;
	return (
		entry.type === "message" &&
		(entry.message.role === "user" || entry.message.role === "assistant" || entry.message.role === "toolResult")
	);
}

function isToolResult(entry: ProjectedSessionEntry): boolean {
	return entry.sourceEntry.type === "message" && entry.sourceEntry.message.role === "toolResult";
}

function isUserMessage(entry: SessionEntry): boolean {
	return entry.type === "message" && entry.message.role === "user";
}

/** Text of a message's content, for detection and serialization. */
export function contentToText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part: { type?: string; text?: string }) => (part.type === "text" && part.text ? part.text : ""))
		.join("\n");
}

function holderBlock(entry: ProjectedSessionEntry): string | undefined {
	const message = entry.messages[0];
	if (!message || !("content" in message)) return undefined;
	const text = contentToText(message.content);
	const at = text.indexOf(ROLLING_PREFIX);
	return at < 0 ? undefined : text.slice(at + ROLLING_PREFIX.length);
}

/** Lines of a memory block. */
export function parseBlockLines(block: string): string[] {
	return block
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.startsWith("- "));
}

function rawContent(entry: SessionEntry): Array<TextContent | ImageContent> | undefined {
	if (entry.type !== "message" || entry.message.role !== "user") return undefined;
	const content = entry.message.content;
	return typeof content === "string" ? [{ type: "text", text: content }] : [...content];
}

/**
 * The span to compact now, or none. The highest tier whose threshold the context passed picks the span size;
 * the span starts after the memory holder (or after the first user message, which stays verbatim and becomes
 * the holder), never reaches into the last `keepRecentTokens`, and never splits a tool call from its results.
 */
export function planRollingSpan(entries: ProjectedSessionEntry[], config: RollingConfig): RollingSpan | undefined {
	const total = contextTokens(entries);
	const tier = [...config.tiers].reverse().find((candidate) => total > candidate.at);
	if (!tier) return undefined;

	const tokens = entries.map(entryTokens);
	let tailStart = entries.length;
	for (let tail = 0; tailStart > 0 && tail < config.keepRecentTokens; ) {
		tailStart--;
		tail += tokens[tailStart];
	}

	// The holder: an earlier one, else the first user message when no compaction summary precedes it.
	let holderIndex = entries.findIndex((entry) => entry.messages.length > 0 && holderBlock(entry) !== undefined);
	let holderInSpan = false;
	let start: number;
	if (holderIndex >= 0) {
		start = holderIndex + 1;
	} else if (entries[0]?.sourceEntry.type !== "compaction") {
		holderIndex = entries.findIndex((entry) => entry.messages.length > 0 && isUserMessage(entry.sourceEntry));
		if (holderIndex < 0) return undefined;
		start = holderIndex + 1;
	} else {
		// After a full compaction: the first editable entry that is not a tool result holds the block.
		start = entries.findIndex(
			(entry, index) =>
				index > 0 && entry.messages.length > 0 && isEditable(entry.sourceEntry) && !isToolResult(entry),
		);
		if (start < 0) return undefined;
		holderIndex = start;
		holderInSpan = true;
	}

	const ids: string[] = [];
	const messages: AgentMessage[] = [];
	let acc = 0;
	let end = start;
	const take = (index: number): void => {
		const entry = entries[index];
		if (entry.messages.length === 0 || !isEditable(entry.sourceEntry)) return;
		ids.push(entry.sourceEntry.id);
		messages.push(...entry.messages);
		acc += tokens[index];
	};
	while (end < tailStart && acc < tier.span) take(end++);
	if (acc < tier.span) return undefined;
	// A tool call's results go with it, even into the recent tail.
	while (end < entries.length && (isToolResult(entries[end]) || entries[end].messages.length === 0)) take(end++);

	const holder = entries[holderIndex];
	const block = holderBlock(holder);
	return {
		tier,
		entryIds: ids,
		holderId: holder.sourceEntry.id,
		holderBase: holderInSpan ? undefined : rawContent(holder.sourceEntry),
		holderLines: block === undefined ? [] : parseBlockLines(block),
		holderInSpan,
		messages,
		tokens: acc,
		contextTokens: total,
	};
}

/** The edits that put `line` in the holder and drop the span from context. */
export function buildRollingEdits(span: RollingSpan, line: string): ContextEditEntryDraft[] {
	const lines = [...span.holderLines, `- ${line}`];
	const block = `${ROLLING_PREFIX}\n${lines.join("\n")}`;
	const content: Array<TextContent | ImageContent> = span.holderBase
		? [...span.holderBase, { type: "text", text: `\n\n${block}` }]
		: [{ type: "text", text: block }];
	const edits: ContextEditEntryDraft[] = [{ type: "context_edit", targetId: span.holderId, replacement: { content } }];
	for (const id of span.entryIds) {
		if (id !== span.holderId) edits.push({ type: "context_edit", targetId: id, replacement: null });
	}
	return edits;
}

/** Whether a span planned earlier still matches the context (no full compaction or branch switch in between). */
export function spanStillApplies(entries: ProjectedSessionEntry[], span: RollingSpan): boolean {
	const live = new Map(entries.map((entry) => [entry.sourceEntry.id, entry]));
	const holder = live.get(span.holderId);
	if (!holder || holder.messages.length === 0) return false;
	const block = holderBlock(holder);
	const lines = block === undefined ? [] : parseBlockLines(block);
	if (lines.length !== span.holderLines.length) return false;
	return span.entryIds.every((id) => (live.get(id)?.messages.length ?? 0) > 0);
}

/** The context as it looks after `edits`, for planning the next span in the same turn. */
export function projectEdits(
	entries: ProjectedSessionEntry[],
	edits: ContextEditEntryDraft[],
): ProjectedSessionEntry[] {
	const byId = new Map(edits.map((edit) => [edit.targetId, edit]));
	return entries.map((entry) => {
		const edit = byId.get(entry.sourceEntry.id);
		if (!edit) return entry;
		if (edit.replacement === null) return { ...entry, messages: [] };
		const content = edit.replacement.content;
		return {
			...entry,
			messages: entry.messages.map((message) => ({ ...message, content }) as AgentMessage),
		};
	});
}

/**
 * Raw messages that rolling compaction dropped from context since the last full compaction, oldest first.
 * The ledger folds them too, so rolled work still counts as done and as progress.
 */
export function rolledMessages(branchEntries: SessionEntry[]): AgentMessage[] {
	let start = 0;
	for (let i = branchEntries.length - 1; i >= 0; i--) {
		if (branchEntries[i].type === "compaction") {
			start = i + 1;
			break;
		}
	}
	const dropped = new Set<string>();
	for (const entry of branchEntries.slice(start)) {
		if (entry.type === "context_edit" && entry.replacement === null) dropped.add(entry.targetId);
	}
	const messages: AgentMessage[] = [];
	for (const entry of branchEntries) {
		if (dropped.has(entry.id) && entry.type === "message") messages.push(entry.message);
	}
	return messages;
}

// ---------------------------------------------------------------------------------------------------------
// Serialization for the summarizer, and the extractive fallback line
// ---------------------------------------------------------------------------------------------------------

const PART_CHARS = 1500;

function clip(text: string, max: number): string {
	const flat = text.replace(/\s+/g, " ").trim();
	if (flat.length <= max) return flat;
	const head = Math.floor(max * 0.7);
	return `${flat.slice(0, head)} … ${flat.slice(flat.length - (max - head))}`;
}

/** The span as plain text, long parts clipped so a small model's window holds it. */
export function serializeSpan(messages: AgentMessage[]): string {
	const lines: string[] = [];
	for (const message of messages) {
		switch (message.role) {
			case "user":
				lines.push(`[user] ${clip(contentToText(message.content), PART_CHARS)}`);
				break;
			case "assistant":
				for (const part of message.content) {
					if (part.type === "text" && part.text.trim()) lines.push(`[agent] ${clip(part.text, PART_CHARS)}`);
					if (part.type === "toolCall") lines.push(`[call] ${describeToolCall(part.name, part.arguments)}`);
				}
				break;
			case "toolResult":
				lines.push(
					`[${message.isError ? "error" : "result"} ${message.toolName}] ${clip(contentToText(message.content), PART_CHARS)}`,
				);
				break;
			case "custom":
				lines.push(`[note] ${clip(contentToText(message.content), PART_CHARS)}`);
				break;
			default:
				break;
		}
	}
	return lines.join("\n");
}

/** A line built without a model: the first instruction, the calls, the last words. */
export function extractiveLine(messages: AgentMessage[], words: number): string {
	const asked = messages.find((message) => message.role === "user");
	const calls: ToolCall[] = [];
	let failed = 0;
	let said = "";
	for (const message of messages) {
		if (message.role === "assistant") {
			for (const part of message.content) {
				if (part.type === "toolCall") calls.push(part);
				if (part.type === "text" && part.text.trim()) said = part.text;
			}
		}
		if (message.role === "toolResult" && message.isError) failed++;
	}
	const parts: string[] = [];
	if (asked) parts.push(`asked: ${clip(contentToText(asked.content), 120)}`);
	if (calls.length > 0) {
		const shown = calls.slice(-3).map((part) => clip(describeToolCall(part.name, part.arguments), 60));
		parts.push(`${calls.length} calls${failed > 0 ? ` (${failed} failed)` : ""}: ${shown.join("; ")}`);
	}
	if (said) parts.push(`said: ${clip(said, 160)}`);
	return capWords(parts.join(" | ") || "(no text in span)", Math.max(words * 2, 30));
}

/** One clean line from a model reply: no thinking, no markup, no line breaks, capped. */
export function cleanLine(reply: string, words: number): string {
	const text = reply
		.replace(/<think>[\s\S]*?<\/think>/gi, " ")
		.replace(/<\/?[a-z-]+>/gi, " ")
		.split("\n")
		.map((line) => line.replace(/^[\s>*#\-•"'`]+|["'`]+$/g, "").trim())
		.filter(Boolean)
		.join(" ");
	return capWords(text, Math.ceil(words * 1.5));
}

function capWords(text: string, max: number): string {
	const words = text.replace(/\s+/g, " ").trim().split(" ");
	return words.length <= max ? words.join(" ") : `${words.slice(0, max).join(" ")} …`;
}

// ---------------------------------------------------------------------------------------------------------
// The memory file
// ---------------------------------------------------------------------------------------------------------

/** Where the memory of a session goes. */
export function memoryFilePath(
	config: Pick<RollingConfig, "memoryFile">,
	session: { file: string | undefined; id: string; dir: string },
): string {
	if (config.memoryFile) return config.memoryFile.replaceAll("{session}", session.id);
	if (session.file) return `${session.file.replace(/\.jsonl$/, "")}.session.md`;
	return `${session.dir}/${session.id}.session.md`;
}

export interface MemoryLine {
	at: Date;
	tier: string;
	tokens: number;
	contextTokens: number;
	firstId: string;
	lastId: string;
	entries: number;
	source: string;
	text: string;
}

function kilo(tokens: number): string {
	return `${(tokens / 1000).toFixed(1)}k`;
}

/** `- 2026-12-26T17:42:10Z [short 8.2k@33.1k a1b2..c3d4 n=14 qwen3.5:4b] text` */
export function formatMemoryLine(line: MemoryLine): string {
	const at = line.at.toISOString().replace(/\.\d{3}Z$/, "Z");
	const span = `${line.firstId}..${line.lastId}`;
	return `- ${at} [${line.tier} ${kilo(line.tokens)}@${kilo(line.contextTokens)} ${span} n=${line.entries} ${line.source}] ${line.text}`;
}

/** Append lines in one write, creating the file with a header line. Append-only, like the ATOMIC logs. */
export function appendMemoryLines(path: string, lines: string[], header: string): void {
	if (lines.length === 0) return;
	mkdirSync(dirname(path), { recursive: true });
	const prefix = existsSync(path) ? "" : `# ${header}\n`;
	appendFileSync(path, `${prefix}${lines.join("\n")}\n`, "utf8");
}

/** The newest memory lines of a file that fit `maxTokens`, oldest first, metadata reduced to the time. */
export function readMemoryForReinjection(path: string, maxTokens: number): string[] {
	if (!existsSync(path)) return [];
	const lines = readFileSync(path, "utf8")
		.split("\n")
		.filter((line) => line.startsWith("- "))
		.map(shortenMemoryLine);
	const kept: string[] = [];
	let chars = 0;
	for (let i = lines.length - 1; i >= 0; i--) {
		chars += lines[i].length + 1;
		if (chars / 4 > maxTokens) break;
		kept.unshift(lines[i]);
	}
	return kept;
}

/** `- 12-26 17:42 text` from a full memory line; carried or foreign lines pass unchanged. */
function shortenMemoryLine(line: string): string {
	const match = /^- (\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):\d{2}Z \[[^\]]*\] (.*)$/.exec(line);
	return match ? `- ${match[2]}-${match[3]} ${match[4]}:${match[5]} ${match[6]}` : line;
}

/** The custom message content that brings the memory back. */
export function memoryMessage(lines: string[]): string {
	return `${MEMORY_PREFIX}\n${lines.join("\n")}`;
}

// ---------------------------------------------------------------------------------------------------------
// The background runner
// ---------------------------------------------------------------------------------------------------------

export interface SummaryRequest {
	text: string;
	words: number;
	tier: RollingTier["name"];
	signal: AbortSignal;
}

export interface SummaryResult {
	text: string;
	/** Model id, or "extract" for the extractive fallback. */
	source: string;
}

/** Writes one line for a span. Throwing or an empty reply falls back to the extractive line. */
export type Summarizer = (request: SummaryRequest) => Promise<SummaryResult>;

interface Job {
	span: RollingSpan;
	controller: AbortController;
	startedAt: number;
	result?: { line: string; source: string; ms: number };
}

export interface RollingStats {
	spans: number;
	tokensFreed: number;
	lastMs: number;
	lastSource: string;
}

export interface RollingCompactorOptions {
	summarize: Summarizer;
	/** Called once per finished line, before it reaches the context. */
	record: (line: string) => void;
	now?: () => number;
}

/**
 * At most one span is summarized at a time. `onTurnEnd` never waits: it starts a job and returns at once;
 * the finished line is applied at a later turn end, if the span still matches the context.
 */
export class RollingCompactor {
	private job: Job | undefined;
	readonly stats: RollingStats = { spans: 0, tokensFreed: 0, lastMs: 0, lastSource: "" };

	private readonly options: RollingCompactorOptions;

	constructor(options: RollingCompactorOptions) {
		this.options = options;
	}

	get busy(): boolean {
		return this.job !== undefined && this.job.result === undefined;
	}

	/** Edits to append now: a finished span, if any. Starts the next job when the context is still over a threshold. */
	onTurnEnd(entries: ProjectedSessionEntry[], config: RollingConfig): ContextEditEntryDraft[] {
		let edits: ContextEditEntryDraft[] = [];
		let view = entries;
		const job = this.job;
		if (job?.result) {
			this.job = undefined;
			if (spanStillApplies(entries, job.span)) {
				edits = buildRollingEdits(job.span, job.result.line);
				view = projectEdits(entries, edits);
				this.stats.spans++;
				this.stats.tokensFreed += contextTokens(entries) - contextTokens(view);
				this.stats.lastMs = job.result.ms;
				this.stats.lastSource = job.result.source;
			}
		}
		if (!this.job) {
			const span = planRollingSpan(view, config);
			if (span) this.start(span, config);
		}
		return edits;
	}

	/** Drop the running job (session switch, shutdown, full compaction). */
	cancel(): void {
		this.job?.controller.abort();
		this.job = undefined;
	}

	private start(span: RollingSpan, config: RollingConfig): void {
		const now = this.options.now ?? Date.now;
		const controller = new AbortController();
		const job: Job = { span, controller, startedAt: now() };
		this.job = job;
		const timer = setTimeout(() => controller.abort(), config.timeoutMs);
		timer.unref?.();
		const request: SummaryRequest = {
			text: serializeSpan(span.messages),
			words: span.tier.words,
			tier: span.tier.name,
			signal: controller.signal,
		};
		const fallback = (): SummaryResult => ({
			text: extractiveLine(span.messages, span.tier.words),
			source: "extract",
		});
		void Promise.resolve()
			.then(() => this.options.summarize(request))
			.then((result) => (result.text.trim() ? result : fallback()))
			.catch(fallback)
			.then((result) => {
				clearTimeout(timer);
				if (this.job !== job) return;
				const text = result.source === "extract" ? result.text : cleanLine(result.text, span.tier.words);
				const ms = now() - job.startedAt;
				const first = span.entryIds[0] ?? span.holderId;
				const last = span.entryIds[span.entryIds.length - 1] ?? first;
				try {
					this.options.record(
						formatMemoryLine({
							at: new Date(now()),
							tier: span.tier.name,
							tokens: span.tokens,
							contextTokens: span.contextTokens,
							firstId: first,
							lastId: last,
							entries: span.entryIds.length,
							source: result.source,
							text,
						}),
					);
				} catch {
					// The memory file is a copy; a failed write must not stop the context from shrinking.
				}
				job.result = { line: text, source: result.source, ms };
			});
	}
}
