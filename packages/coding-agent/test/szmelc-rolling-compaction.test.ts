import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectedSessionEntry, SessionEntry } from "../src/core/session-manager.ts";
import { previousMemoryPath } from "../src/extensions/context-ledger/index.ts";
import {
	appendMemoryLines,
	buildRollingEdits,
	cleanLine,
	contextTokens,
	extractiveLine,
	formatMemoryLine,
	memoryFilePath,
	planRollingSpan,
	projectEdits,
	ROLLING_PREFIX,
	RollingCompactor,
	type RollingConfig,
	readMemoryForReinjection,
	resolveRollingConfig,
	rolledMessages,
	type SummaryRequest,
	spanStillApplies,
} from "../src/extensions/context-ledger/rolling.ts";
import { gpuGateOpen, isLocalModel, parseModelRef } from "../src/extensions/context-ledger/rolling-summarizer.ts";

let nextId = 0;

function entry(message: AgentMessage): ProjectedSessionEntry {
	nextId++;
	const sourceEntry: SessionEntry = {
		type: "message",
		id: `e${nextId}`,
		parentId: null,
		timestamp: new Date(0).toISOString(),
		message,
	};
	return { sourceEntry, messages: [message] };
}

/** About `tokens` tokens of text (4 characters a token). */
function text(tokens: number, fill = "x"): string {
	return fill.repeat(tokens * 4);
}

function user(tokens: number, fill = "u"): ProjectedSessionEntry {
	return entry({ role: "user", content: [{ type: "text", text: text(tokens, fill) }], timestamp: 0 });
}

function said(tokens: number): ProjectedSessionEntry {
	return entry(fauxAssistantMessage(text(tokens, "a")));
}

function call(id: string, command: string): ProjectedSessionEntry {
	return entry(fauxAssistantMessage([fauxToolCall("bash", { command }, { id })], { stopReason: "toolUse" }));
}

function result(id: string, tokens: number): ProjectedSessionEntry {
	return entry({
		role: "toolResult",
		toolCallId: id,
		toolName: "bash",
		content: [{ type: "text", text: text(tokens, "r") }],
		isError: false,
		timestamp: 0,
	});
}

/** A run of tool calls of `tokens` each. */
function work(calls: number, tokens: number): ProjectedSessionEntry[] {
	const entries: ProjectedSessionEntry[] = [];
	for (let i = 0; i < calls; i++) {
		const id = `call${nextId}`;
		entries.push(call(id, `step ${i}`), result(id, tokens));
	}
	return entries;
}

function compaction(): ProjectedSessionEntry {
	nextId++;
	const sourceEntry: SessionEntry = {
		type: "compaction",
		id: `c${nextId}`,
		parentId: null,
		timestamp: new Date(0).toISOString(),
		summary: "summary",
		firstKeptEntryId: "e0",
		tokensBefore: 0,
	};
	return {
		sourceEntry,
		messages: [{ role: "compactionSummary", summary: "summary", tokensBefore: 0, timestamp: 0 } as AgentMessage],
	};
}

const CONFIG: RollingConfig = resolveRollingConfig({
	rollingCompaction: { shortAt: 1_000, shortSpan: 200, longAt: 3_000, longSpan: 400, keepRecentTokens: 300 },
});

const ids = (entries: ProjectedSessionEntry[]) => entries.map((e) => e.sourceEntry.id);

describe("resolveRollingConfig", () => {
	it("defaults to short lines above 32k and long lines above 64k, with the session's model", () => {
		const config = resolveRollingConfig({});
		expect(config.tiers).toEqual([
			{ name: "short", at: 32_768, span: 8_192, words: 20 },
			{ name: "long", at: 65_536, span: 16_384, words: 60 },
		]);
		expect(config).toMatchObject({ enabled: true, model: "same", keepRecentTokens: 16_384, reinject: true });
	});

	it("drops a tier switched off with a zero threshold", () => {
		expect(resolveRollingConfig({ rollingCompaction: { longAt: 0 } }).tiers.map((t) => t.name)).toEqual(["short"]);
	});
});

describe("planRollingSpan", () => {
	it("does nothing below the first threshold", () => {
		expect(planRollingSpan([user(10), ...work(4, 100)], CONFIG)).toBeUndefined();
	});

	it("takes the oldest short span after the first user message, which stays verbatim and holds the lines", () => {
		const goal = user(10, "g");
		const entries = [goal, ...work(12, 100)];
		const span = planRollingSpan(entries, CONFIG);

		expect(span?.tier.name).toBe("short");
		expect(span?.holderId).toBe(goal.sourceEntry.id);
		expect(span?.holderInSpan).toBe(false);
		expect(span?.holderBase).toEqual([{ type: "text", text: text(10, "g") }]);
		// The first call and its result, then the second call and its result: 2 + 100 + 2 + 100 tokens.
		expect(span?.entryIds).toEqual(ids(entries.slice(1, 5)));
		expect(span?.tokens).toBeGreaterThanOrEqual(200);
	});

	it("switches to long spans above the second threshold", () => {
		const span = planRollingSpan([user(10), ...work(32, 100)], CONFIG);
		expect(span?.tier.name).toBe("long");
		expect(span?.tokens).toBeGreaterThanOrEqual(400);
	});

	it("never ends a span between a tool call and its result", () => {
		// The span fills up on the call, so the result has to come along.
		const entries = [user(10), said(199), ...work(10, 100)];
		const span = planRollingSpan(entries, CONFIG);
		const last = entries.find((e) => e.sourceEntry.id === span?.entryIds.at(-1));
		expect(last?.sourceEntry.type === "message" && last.sourceEntry.message.role).toBe("toolResult");
	});

	it("keeps the recent tail raw", () => {
		// 1,010 tokens, but everything after the goal sits in the 1,000-token tail.
		const config = { ...CONFIG, keepRecentTokens: 1_000 };
		expect(planRollingSpan([user(10), ...work(10, 100)], config)).toBeUndefined();
	});

	it("after a full compaction, the first span's first entry becomes the holder", () => {
		const entries = [compaction(), ...work(12, 100)];
		const span = planRollingSpan(entries, CONFIG);
		expect(span?.holderId).toBe(entries[1].sourceEntry.id);
		expect(span?.holderInSpan).toBe(true);
		expect(span?.entryIds[0]).toBe(entries[1].sourceEntry.id);
		const edits = buildRollingEdits(span!, "did things");
		expect(edits[0]).toEqual({
			type: "context_edit",
			targetId: entries[1].sourceEntry.id,
			replacement: { content: [{ type: "text", text: `${ROLLING_PREFIX}\n- did things` }] },
		});
		expect(edits.slice(1).every((edit) => edit.replacement === null)).toBe(true);
	});
});

describe("buildRollingEdits", () => {
	it("appends to the holder and drops the span, and the next span starts after it", () => {
		const goal = user(10, "g");
		const entries = [goal, ...work(14, 100)];
		const first = planRollingSpan(entries, CONFIG)!;
		const edits = buildRollingEdits(first, "ran steps 0-1, all green");

		expect(edits[0].targetId).toBe(goal.sourceEntry.id);
		expect(edits[0].replacement).toEqual({
			content: [
				{ type: "text", text: text(10, "g") },
				{ type: "text", text: `\n\n${ROLLING_PREFIX}\n- ran steps 0-1, all green` },
			],
		});
		expect(edits.slice(1).map((edit) => edit.targetId)).toEqual(first.entryIds);

		const after = projectEdits(entries, edits);
		// The span minus the new block (prefix and line) in the holder.
		expect(contextTokens(entries) - contextTokens(after)).toBeGreaterThan(150);
		expect(spanStillApplies(entries, first)).toBe(true);
		// The holder changed, so a span planned against the old holder no longer applies.
		expect(spanStillApplies(after, first)).toBe(false);

		const second = planRollingSpan(after, CONFIG)!;
		expect(second.holderId).toBe(goal.sourceEntry.id);
		expect(second.holderLines).toEqual(["- ran steps 0-1, all green"]);
		expect(second.entryIds[0]).toBe(entries[5].sourceEntry.id);
		const text2 = buildRollingEdits(second, "steps 2-3")[0].replacement;
		expect(JSON.stringify(text2)).toContain("- ran steps 0-1, all green\\n- steps 2-3");
	});
});

describe("lines", () => {
	it("cleans a model reply into one line", () => {
		expect(cleanLine("<think>hmm\nlong</think>\n\n- Fixed the parser in src/a.ts; tests green.\n", 20)).toBe(
			"Fixed the parser in src/a.ts; tests green.",
		);
		expect(cleanLine(Array(100).fill("w").join(" "), 10).split(" ")).toHaveLength(16);
	});

	it("writes an extractive line without a model", () => {
		const line = extractiveLine(
			[...user(5, "q").messages, ...work(2, 5).flatMap((e) => e.messages), ...said(3).messages],
			20,
		);
		expect(line).toMatch(/^asked: q+ \| 2 calls: \$ step 0; \$ step 1 \| said: a+$/);
	});
});

describe("memory file", () => {
	const dirs: string[] = [];
	afterEach(() => {
		for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});
	const tempFile = () => {
		const dir = mkdtempSync(join(tmpdir(), "rolling-"));
		dirs.push(dir);
		return join(dir, "sub", "s.session.md");
	};

	it("lives next to the session file unless set", () => {
		const session = { file: "/s/2026_abc.jsonl", id: "abc", dir: "/s" };
		expect(memoryFilePath({ memoryFile: "" }, session)).toBe("/s/2026_abc.session.md");
		expect(memoryFilePath({ memoryFile: "/m/{session}.md" }, session)).toBe("/m/abc.md");
		expect(memoryFilePath({ memoryFile: "" }, { ...session, file: undefined })).toBe("/s/abc.session.md");
		expect(previousMemoryPath("/s/2026-12-26T17-00_abc.jsonl", "/m/{session}.md")).toBe("/m/abc.md");
	});

	it("appends one line per span with time, tier and span range, and reads the newest back", () => {
		const path = tempFile();
		const line = (n: number) =>
			formatMemoryLine({
				at: new Date(Date.UTC(2026, 11, 26, 17, n, 5)),
				tier: "short",
				tokens: 8_200,
				contextTokens: 33_100,
				firstId: `a${n}`,
				lastId: `b${n}`,
				entries: 14,
				source: "qwen3.5:4b",
				text: `line ${n}`,
			});
		expect(line(1)).toBe("- 2026-12-26T17:01:05Z [short 8.2k@33.1k a1..b1 n=14 qwen3.5:4b] line 1");
		appendMemoryLines(path, [line(1)], "session memory x");
		appendMemoryLines(path, [line(2), line(3)], "session memory x");

		expect(readFileSync(path, "utf8").split("\n")).toEqual(["# session memory x", line(1), line(2), line(3), ""]);
		expect(readMemoryForReinjection(path, 1_000)).toEqual([
			"- 12-26 17:01 line 1",
			"- 12-26 17:02 line 2",
			"- 12-26 17:03 line 3",
		]);
		// About 6 tokens a line: the cap keeps the newest.
		expect(readMemoryForReinjection(path, 12)).toEqual(["- 12-26 17:02 line 2", "- 12-26 17:03 line 3"]);
		expect(readMemoryForReinjection(join(path, "missing"), 1_000)).toEqual([]);
	});
});

describe("RollingCompactor", () => {
	function deferred() {
		let resolve!: (text: string) => void;
		let reject!: (error: Error) => void;
		const promise = new Promise<string>((res, rej) => {
			resolve = res;
			reject = rej;
		});
		return { promise, resolve, reject };
	}
	const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

	it("never waits for the model: the line lands at a later turn end", async () => {
		const reply = deferred();
		const requests: SummaryRequest[] = [];
		const recorded: string[] = [];
		const compactor = new RollingCompactor({
			summarize: async (request) => {
				requests.push(request);
				return { text: await reply.promise, source: "small" };
			},
			record: (line) => recorded.push(line),
		});
		const entries = [user(10), ...work(12, 100)];

		const started = performance.now();
		expect(compactor.onTurnEnd(entries, CONFIG)).toEqual([]);
		expect(performance.now() - started).toBeLessThan(50);
		await flush();
		expect(compactor.busy).toBe(true);
		expect(requests).toHaveLength(1);
		expect(requests[0]).toMatchObject({ words: 20, tier: "short" });
		expect(requests[0].text).toContain("[call] $ step 0");
		// Still waiting: no edits, and no second request for the same span.
		expect(compactor.onTurnEnd(entries, CONFIG)).toEqual([]);
		expect(requests).toHaveLength(1);

		reply.resolve("Ran steps 0 and 1.");
		await flush();
		expect(recorded).toHaveLength(1);
		expect(recorded[0]).toMatch(/^- \S+Z \[short 0\.2k@1\.\dk e\d+\.\.e\d+ n=4 small\] Ran steps 0 and 1\.$/);

		const edits = compactor.onTurnEnd(entries, CONFIG);
		expect(edits[0].replacement).toMatchObject({
			content: [{}, { text: `\n\n${ROLLING_PREFIX}\n- Ran steps 0 and 1.` }],
		});
		expect(compactor.stats).toMatchObject({ spans: 1, lastSource: "small" });
		expect(compactor.stats.tokensFreed).toBeGreaterThan(150);
		// The context after the edits is still over the threshold, so the next span is already on its way.
		await flush();
		expect(requests).toHaveLength(2);
	});

	it("falls back to an extractive line when the model fails", async () => {
		const recorded: string[] = [];
		const compactor = new RollingCompactor({
			summarize: async () => {
				throw new Error("gate closed");
			},
			record: (line) => recorded.push(line),
		});
		const entries = [user(10), ...work(12, 100)];
		compactor.onTurnEnd(entries, CONFIG);
		await flush();
		expect(recorded[0]).toContain(" extract] 2 calls: $ step 0; $ step 1");
		expect(compactor.onTurnEnd(entries, CONFIG)).not.toEqual([]);
	});

	it("drops a finished line whose span left the context", async () => {
		const compactor = new RollingCompactor({ summarize: async () => ({ text: "x", source: "s" }), record: () => {} });
		compactor.onTurnEnd([user(10), ...work(12, 100)], CONFIG);
		await flush();
		// A full compaction replaced the history in between.
		expect(compactor.onTurnEnd([compaction(), user(10)], CONFIG)).toEqual([]);
		expect(compactor.stats.spans).toBe(0);
	});
});

describe("summarizer helpers", () => {
	it("parses model references with slashes and colons in the id", () => {
		expect(parseModelRef("ollama/hf.co/unsloth/gemma:Q8_0")).toEqual({
			provider: "ollama",
			id: "hf.co/unsloth/gemma:Q8_0",
		});
		expect(parseModelRef("same")).toBeUndefined();
	});

	it("treats local servers as GPU work and reads the quiet gate", () => {
		expect(isLocalModel({ provider: "ollama", baseUrl: "http://example.com" })).toBe(true);
		expect(isLocalModel({ provider: "router", baseUrl: "http://127.0.0.1:4000/v1" })).toBe(true);
		expect(isLocalModel({ provider: "anthropic", baseUrl: "https://api.anthropic.com" })).toBe(false);
		const dir = mkdtempSync(join(tmpdir(), "gate-"));
		try {
			const file = join(dir, "gpu-gate.json");
			expect(gpuGateOpen(file)).toBe(true);
			writeFileSync(file, JSON.stringify({ open: false, reason: "dnd" }));
			expect(gpuGateOpen(file)).toBe(false);
			// A fresh open file allows the GPU; a stale one (no watcher) does not, like the gate's own readers.
			const now = Date.parse("2026-12-26T18:00:00Z");
			writeFileSync(file, JSON.stringify({ open: true, updated: new Date(now - 1000).toISOString() }));
			expect(gpuGateOpen(file, now)).toBe(true);
			writeFileSync(file, JSON.stringify({ open: true, updated: new Date(now - 60_000).toISOString() }));
			expect(gpuGateOpen(file, now)).toBe(false);
			writeFileSync(file, JSON.stringify({ open: true }));
			expect(gpuGateOpen(file, now)).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("rolledMessages", () => {
	it("returns the raw messages rolled away since the last full compaction", () => {
		const [old, kept, rolled] = [user(5, "o"), user(5, "k"), user(5, "r")].map((e) => e.sourceEntry);
		const edit = (targetId: string, n: number): SessionEntry => ({
			type: "context_edit",
			id: `x${n}`,
			parentId: null,
			timestamp: new Date(0).toISOString(),
			targetId,
			replacement: null,
		});
		const branch = [old, edit(old.id, 1), compaction().sourceEntry, kept, rolled, edit(rolled.id, 2)];
		expect(rolledMessages(branch)).toEqual([rolled.type === "message" && rolled.message]);
	});
});
