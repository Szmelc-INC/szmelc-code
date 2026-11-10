import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxToolCall, type JsonObject } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import {
	type CompactionBudget,
	DEFAULT_COMPACTION_SETTINGS,
	estimateTokens,
	fitCompactionSettings,
	shouldCompact,
} from "../src/core/compaction/index.ts";
import type { ProjectedSessionEntry, SessionEntry } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { EVICTED_PREFIX, planEvictions } from "../src/extensions/context-ledger/eviction.ts";
import { foldLedger, type Ledger, renderLedger } from "../src/extensions/context-ledger/ledger.ts";

let nextId = 0;

function messageEntry(message: AgentMessage): SessionEntry {
	nextId++;
	return { type: "message", id: `m${nextId}`, parentId: null, timestamp: new Date(0).toISOString(), message };
}

function compactionEntry(ledger: Ledger): SessionEntry {
	nextId++;
	return {
		type: "compaction",
		id: `c${nextId}`,
		parentId: null,
		timestamp: new Date(0).toISOString(),
		summary: renderLedger(ledger),
		firstKeptEntryId: "m0",
		tokensBefore: 0,
		details: ledger,
	};
}

function user(text: string): AgentMessage {
	return { role: "user", content: [{ type: "text", text }], timestamp: 0 };
}

function call(id: string, name: string, args: JsonObject): AgentMessage {
	const toolCall = fauxToolCall(name, args, { id });
	return fauxAssistantMessage([toolCall], { stopReason: "toolUse" });
}

function result(id: string, toolName: string, text: string, isError = false): AgentMessage {
	return { role: "toolResult", toolCallId: id, toolName, content: [{ type: "text", text }], isError, timestamp: 0 };
}

function fold(branch: SessionEntry[], messages: AgentMessage[], note?: string): Ledger {
	return foldLedger({ branchEntries: branch, messages, previousSummary: undefined, note });
}

describe("fitCompactionSettings", () => {
	const none = new Set<CompactionBudget>();

	it("keeps budgets that fit a large window", () => {
		expect(fitCompactionSettings(DEFAULT_COMPACTION_SETTINGS, 200_000, none)).toBe(DEFAULT_COMPACTION_SETTINGS);
	});

	it("scales the default budgets into a 32k window so the kept tail sits below the threshold", () => {
		const fitted = fitCompactionSettings(DEFAULT_COMPACTION_SETTINGS, 32_768, none);
		expect(fitted.reserveTokens + fitted.keepRecentTokens).toBeLessThanOrEqual(16_384);
		// Unfitted, the 20k kept tail alone is above the 16k threshold and every turn compacts again.
		expect(shouldCompact(DEFAULT_COMPACTION_SETTINGS.keepRecentTokens, 32_768, DEFAULT_COMPACTION_SETTINGS)).toBe(
			true,
		);
		expect(shouldCompact(fitted.keepRecentTokens + 4_000, 32_768, fitted)).toBe(false);
	});

	it("keeps budgets the user chose and scales only the rest", () => {
		const settings = { ...DEFAULT_COMPACTION_SETTINGS, reserveTokens: 4_000 };
		const fitted = fitCompactionSettings(settings, 32_768, new Set(["reserveTokens"]));
		expect(fitted).toEqual({ ...settings, keepRecentTokens: 12_384 });
		expect(fitCompactionSettings(settings, 32_768, new Set(["reserveTokens", "keepRecentTokens"]))).toBe(settings);
	});
});

describe("SettingsManager.getCompactionSettings", () => {
	const model = { provider: "ollama", id: "qwen", contextWindow: 32_768 };

	it("fits defaults to the model's window and keeps configured values", () => {
		expect(SettingsManager.inMemory().getCompactionSettings(model)).toEqual(
			fitCompactionSettings(DEFAULT_COMPACTION_SETTINGS, 32_768, new Set()),
		);
		const configured = SettingsManager.inMemory({
			compaction: { modelOverrides: { "ollama/qwen": { keepRecentTokens: 30_000 } } },
		});
		expect(configured.getCompactionSettings(model).keepRecentTokens).toBe(30_000);
	});
});

describe("foldLedger", () => {
	it("copies the goal verbatim and records changed files, checks, and commits", () => {
		const goal = "Make the parser accept trailing commas.\nKeep the public API.";
		const messages = [
			user(goal),
			call("1", "edit", { path: "src/parser.ts" }),
			result("1", "edit", "ok"),
			call("2", "bash", { command: "npm test" }),
			result("2", "bash", "12 passed"),
			call("3", "bash", { command: 'git commit -m "parser: trailing commas"' }),
			result("3", "bash", "1 file changed"),
			call("4", "bash", { command: "cat test/parser.test.ts" }),
			result("4", "bash", "contents"),
			fauxAssistantMessage("Committed; next I will update the docs."),
		];
		const ledger = fold(messages.map(messageEntry), messages);

		expect(ledger.goal).toBe(goal);
		expect(ledger.done).toEqual([
			"changed src/parser.ts",
			"passed: `npm test`",
			'committed: `git commit -m "parser: trailing commas"`',
		]);
		expect(ledger.lastWords).toBe("Committed; next I will update the docs.");
		expect(renderLedger(ledger)).toContain(goal);
	});

	it("records a failing check with the files changed before it and its error line", () => {
		const messages = [
			user("fix the cache"),
			call("1", "write", { path: "src/cache.ts" }),
			result("1", "write", "ok"),
			call("2", "bash", { command: "npx vitest --run test/cache.test.ts" }),
			result("2", "bash", "RUN v3\n\nAssertionError: expected 2 to be 1\n\nexit code 1", true),
		];
		const ledger = fold(messages.map(messageEntry), messages);

		expect(ledger.failed).toEqual([
			"`npx vitest --run test/cache.test.ts` failed (after changing src/cache.ts): AssertionError: expected 2 to be 1",
		]);
	});

	it("keeps failed approaches through later folds", () => {
		const first = [
			user("fix the cache"),
			call("1", "bash", { command: "npm test" }),
			result("1", "bash", "Error: boom", true),
		];
		const branch = first.map(messageEntry);
		const ledger1 = fold(branch, first);
		branch.push(compactionEntry(ledger1));

		const second = [call("2", "bash", { command: "npm run build" }), result("2", "bash", "built")];
		branch.push(...second.map(messageEntry));
		const ledger2 = fold(branch, second);
		branch.push(compactionEntry(ledger2));

		const ledger3 = fold(branch, [fauxAssistantMessage("still thinking")]);
		expect(ledger3.goal).toBe("fix the cache");
		expect(ledger3.failed).toEqual(["`npm test` failed: Error: boom"]);
		expect(ledger3.done).toEqual(["passed: `npm run build`"]);
		expect(renderLedger(ledger3)).toContain("`npm test` failed: Error: boom");
	});

	it("counts compactions without progress and resets on a user message", () => {
		const branch = [messageEntry(user("goal"))];
		let ledger = fold(branch, [user("goal")]);
		expect(ledger.idleCompactions).toBe(0);
		for (let i = 1; i <= 2; i++) {
			branch.push(compactionEntry(ledger));
			ledger = fold(branch, [fauxAssistantMessage("reading more files")]);
			expect(ledger.idleCompactions).toBe(i);
		}
		branch.push(compactionEntry(ledger), messageEntry(user("try the other parser")));
		ledger = fold(branch, []);
		expect(ledger.idleCompactions).toBe(0);
	});

	it("counts a repeated passing check as progress", () => {
		const branch = [messageEntry(user("goal"))];
		const work = [call("1", "bash", { command: "npm test" }), result("1", "bash", "ok")];
		let ledger = fold(branch, work);
		branch.push(compactionEntry(ledger));
		ledger = fold(branch, work);
		expect(ledger.done).toEqual(["passed: `npm test`"]);
		expect(ledger.idleCompactions).toBe(0);
	});

	it("reads a failing check's error from the session record when its output was evicted", () => {
		const raw = result("1", "bash", "AssertionError: expected 2 to be 1", true);
		const stub = result("1", "bash", `${EVICTED_PREFIX}: $ npm test returned 3000 characters]`, true);
		const branch = [
			messageEntry(user("goal")),
			messageEntry(call("1", "bash", { command: "npm test" })),
			messageEntry(raw),
		];
		const ledger = fold(branch, [call("1", "bash", { command: "npm test" }), stub]);
		expect(ledger.failed).toEqual(["`npm test` failed: AssertionError: expected 2 to be 1"]);
	});

	it("renders a long ledger small enough for a 32k window", () => {
		const ledger: Ledger = {
			kind: "szmelc-ledger",
			goal: "goal",
			instructions: Array.from({ length: 100 }, (_, i) => `instruction ${i} `.repeat(40).slice(0, 600)),
			done: Array.from({ length: 100 }, (_, i) => `changed src/file-${i}.ts`),
			failed: Array.from({ length: 100 }, (_, i) => `\`npm test\` failed: ${"AssertionError ".repeat(30)}${i}`),
			lastWords: "words ".repeat(250),
			idleCompactions: 0,
		};
		const summary = renderLedger(ledger);
		expect(estimateTokens(user(summary))).toBeLessThan(32_768 * 0.15);
		expect(summary).toContain("(92 older items not shown)");
	});

	it("keeps a pre-ledger summary and the /compact note", () => {
		const ledger = foldLedger({
			branchEntries: [messageEntry(user("goal"))],
			messages: [],
			previousSummary: "## Goal\nold model summary",
			note: "focus on the parser",
		});
		expect(ledger.earlierSummary).toBe("## Goal\nold model summary");
		expect(ledger.instructions).toEqual(["(note for this compaction) focus on the parser"]);
	});
});

function projected(messages: AgentMessage[]): ProjectedSessionEntry[] {
	return messages.map((message) => ({ sourceEntry: messageEntry(message), messages: [message] }));
}

describe("planEvictions", () => {
	const big = "x".repeat(7_000);

	it("changes nothing below the high-water mark", () => {
		const entries = projected([user("go"), call("1", "read", { path: "a.ts" }), result("1", "read", big)]);
		expect(planEvictions(entries, 100_000)).toEqual([]);
	});

	it("stubs old results in one batch and keeps the fresh tail and small results", () => {
		const messages = [
			user("go"),
			call("1", "read", { path: "a.ts" }),
			result("1", "read", big),
			call("2", "bash", { command: "ls" }),
			result("2", "bash", "a.ts b.ts"),
			call("3", "read", { path: "b.ts" }),
			result("3", "read", big),
			call("4", "read", { path: "c.ts" }),
			result("4", "read", big),
		];
		const entries = projected(messages);
		// About 6,000 tokens against a 6,000-token window: above 60%, and the tail holds the last result.
		const edits = planEvictions(entries, 6_000);

		expect(edits.map((edit) => edit.targetId)).toEqual([entries[2].sourceEntry.id, entries[6].sourceEntry.id]);
		const stub = edits[0].replacement?.content;
		expect(stub).toEqual([
			{
				type: "text",
				text: `${EVICTED_PREFIX}: read({"path":"a.ts"}) returned 7000 characters in 1 lines. Run it again if you need it.]`,
			},
		]);
	});

	it("does not stub a result twice", () => {
		const stubbed = `${EVICTED_PREFIX}: read({}) returned ${"9".repeat(2_000)}]`;
		const entries = projected([
			user("go"),
			result("1", "read", stubbed),
			result("2", "read", big),
			result("3", "read", big),
		]);
		expect(planEvictions(entries, 5_000).map((edit) => edit.targetId)).toEqual([entries[2].sourceEntry.id]);
	});
});
