import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionAPI } from "../../src/core/extensions/types.ts";
import type { Settings } from "../../src/core/settings-manager.ts";
import { EVICTED_PREFIX } from "../../src/extensions/context-ledger/eviction.ts";
import { createContextLedgerExtension } from "../../src/extensions/context-ledger/index.ts";
import { isLedger, LEDGER_KIND, type Ledger } from "../../src/extensions/context-ledger/ledger.ts";
import { MEMORY_PREFIX, ROLLING_PREFIX } from "../../src/extensions/context-ledger/rolling.ts";
import { createHarness, createTestUiContext, type Harness } from "./harness.ts";

const LEDGER_ON: Partial<Settings> = {
	experiments: { "context-ledger": true },
	compaction: { keepRecentTokens: 50 },
};

function bashTool(output: (command: string) => string): AgentTool {
	return {
		name: "bash",
		label: "Bash",
		description: "Run a command",
		parameters: Type.Object({ command: Type.String() }),
		execute: async (_id, params) => ({
			content: [{ type: "text", text: output((params as { command: string }).command) }],
			details: {},
		}),
	};
}

describe("context-ledger extension", () => {
	const harnesses: Harness[] = [];
	afterEach(() => {
		for (const harness of harnesses.splice(0)) harness.cleanup();
	});

	async function setup(settings: Partial<Settings>, contextWindow = 100_000) {
		const notifications: string[] = [];
		const harness = await createHarness({
			settings,
			models: [{ id: "local", contextWindow }],
			tools: [bashTool((command) => (command === "dump" ? "x".repeat(8_000) : `ran ${command}`))],
			extensionFactories: [createContextLedgerExtension()],
		});
		harnesses.push(harness);
		await harness.session.bindExtensions({
			uiContext: createTestUiContext({ notify: (message) => notifications.push(message) }),
		});
		return { harness, notifications };
	}

	async function runWork(harness: Harness): Promise<void> {
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("bash", { command: "npm test" }), { stopReason: "toolUse" }),
			fauxAssistantMessage("Tests pass. ".repeat(40)),
			fauxAssistantMessage("Next: the docs. ".repeat(40)),
		]);
		await harness.session.prompt("Make the tests pass.");
		await harness.session.prompt("Now update the docs.");
	}

	it("compacts into a ledger without calling the model", async () => {
		const { harness } = await setup(LEDGER_ON);
		await runWork(harness);

		const result = await harness.session.compact();

		expect(harness.getPendingResponseCount()).toBe(0);
		expect(result.usage).toBeUndefined();
		expect(isLedger(result.details)).toBe(true);
		const ledger = result.details as Ledger;
		expect(ledger.goal).toBe("Make the tests pass.");
		expect(ledger.done).toContain("passed: `npm test`");
		expect(result.summary).toContain("# Work ledger");
	});

	it("leaves compaction to the model while the experiment is off", async () => {
		const { harness } = await setup({ compaction: { keepRecentTokens: 50 } });
		await runWork(harness);
		// The cut splits the second turn, so the model writes the history summary and the turn prefix.
		harness.appendResponses([fauxAssistantMessage("## Goal\nmodel summary"), fauxAssistantMessage("prefix")]);

		const result = await harness.session.compact();

		expect(result.summary).toContain("model summary");
		expect(isLedger(result.details)).toBe(false);
	});

	it("stubs old tool output after a turn once the context passes the high-water mark", async () => {
		const { harness } = await setup(LEDGER_ON, 6_000);
		const requests: string[] = [];
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("bash", { command: "dump" }), { stopReason: "toolUse" }),
			fauxAssistantMessage(fauxToolCall("bash", { command: "dump" }), { stopReason: "toolUse" }),
			(context) => {
				requests.push(JSON.stringify(context.messages));
				return fauxAssistantMessage("done");
			},
		]);

		await harness.session.prompt("Look at the dumps.");

		const edits = harness.sessionManager.getBranch().filter((entry) => entry.type === "context_edit");
		expect(edits).toHaveLength(1);
		expect(requests[0]).toContain(`${EVICTED_PREFIX}: $ dump returned 8000 characters`);
	});

	it("keeps a failing check's error in the ledger after its output was evicted", async () => {
		const tool: AgentTool = {
			name: "bash",
			label: "Bash",
			description: "Run a command",
			parameters: Type.Object({ command: Type.String() }),
			execute: async (_id, params) => {
				if ((params as { command: string }).command === "npm test") {
					throw new Error(`${"log line\n".repeat(400)}AssertionError: expected 2 to be 1`);
				}
				return { content: [{ type: "text", text: "x".repeat(8_000) }], details: {} };
			},
		};
		const harness = await createHarness({
			// Explicit budgets: no automatic compaction folds the failure before eviction stubs it.
			settings: { ...LEDGER_ON, compaction: { keepRecentTokens: 50, reserveTokens: 100 } },
			models: [{ id: "local", contextWindow: 8_000 }],
			tools: [tool],
			extensionFactories: [createContextLedgerExtension()],
		});
		harnesses.push(harness);
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("bash", { command: "npm test" }), { stopReason: "toolUse" }),
			fauxAssistantMessage(fauxToolCall("bash", { command: "cat big.log" }), { stopReason: "toolUse" }),
			fauxAssistantMessage(fauxToolCall("bash", { command: "cat big.log" }), { stopReason: "toolUse" }),
			fauxAssistantMessage("Looking at it."),
		]);
		await harness.session.prompt("Make the tests pass.");
		expect(harness.sessionManager.getBranch().some((entry) => entry.type === "context_edit")).toBe(true);

		const result = await harness.session.compact();

		expect((result.details as Ledger).failed).toEqual(["`npm test` failed: AssertionError: expected 2 to be 1"]);
	});

	it("stops a run and tells the user after compactions without progress", async () => {
		let api: ExtensionAPI | undefined;
		const notifications: string[] = [];
		const harness = await createHarness({
			settings: LEDGER_ON,
			models: [{ id: "local", contextWindow: 6_000 }],
			tools: [bashTool(() => "x".repeat(12_000))],
			extensionFactories: [
				createContextLedgerExtension(),
				(pi) => {
					api = pi;
				},
			],
		});
		harnesses.push(harness);
		await harness.session.bindExtensions({
			uiContext: createTestUiContext({ notify: (message) => notifications.push(message) }),
		});
		harness.setResponses([fauxAssistantMessage("Starting.")]);
		await harness.session.prompt("Make the tests pass.");
		const idle: Ledger = {
			kind: LEDGER_KIND,
			goal: "Make the tests pass.",
			instructions: [],
			done: [],
			failed: [],
			lastWords: "",
			idleCompactions: 2,
		};
		harness.sessionManager.appendCompaction("ledger", harness.sessionManager.getBranch()[0].id, 0, idle, true);

		// A run the user did not start: the tool output crosses the threshold, and the compaction before the
		// next request is the third without progress.
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("bash", { command: "cat big.log" }), { stopReason: "toolUse" }),
			fauxAssistantMessage("never requested"),
		]);
		await api?.sendMessage({ customType: "tick", content: "keep going", display: false }, { triggerTurn: true });
		await harness.session.waitForIdle();

		expect(notifications.some((message) => message.startsWith("No progress over the last 3 compactions"))).toBe(true);
		// The faux provider dequeues the response even for an aborted request.
		expect(harness.session.messages.at(-1)).toMatchObject({ role: "assistant", stopReason: "aborted", content: [] });
	});

	it("rolls the oldest history into one-liners during a run and brings the memory back after compaction", async () => {
		const harness = await createHarness({
			settings: {
				...LEDGER_ON,
				compaction: { keepRecentTokens: 50, reserveTokens: 100 },
				rollingCompaction: { model: "none", shortAt: 1_000, shortSpan: 300, longAt: 0, keepRecentTokens: 400 },
			},
			models: [{ id: "local", contextWindow: 100_000 }],
			tools: [bashTool((command) => `${command}: ${"o".repeat(1_600)}`)],
			extensionFactories: [createContextLedgerExtension()],
		});
		harnesses.push(harness);
		harness.settingsManager.setNestedSetting(
			"rollingCompaction",
			"memoryFile",
			join(harness.tempDir, "{session}.session.md"),
		);
		const requests: string[] = [];
		const steps = Array.from({ length: 8 }, (_, i) =>
			fauxAssistantMessage(fauxToolCall("bash", { command: i === 0 ? "npm test" : `step ${i}` }), {
				stopReason: "toolUse",
			}),
		);
		harness.setResponses([
			...steps,
			(context) => {
				requests.push(JSON.stringify(context.messages));
				return fauxAssistantMessage("All steps done.");
			},
		]);

		await harness.session.prompt("Run the eight steps.");

		const edits = harness.sessionManager.getBranch().filter((entry) => entry.type === "context_edit");
		expect(edits.length).toBeGreaterThan(1);
		// The goal stays verbatim in front of the lines; the oldest steps are gone from the request.
		expect(requests[0]).toContain("Run the eight steps.");
		expect(requests[0]).toContain(ROLLING_PREFIX);
		expect(requests[0]).not.toContain("npm test: ooo");
		expect(requests[0]).toContain("step 7: ooo");

		const memory = join(harness.tempDir, `${harness.sessionManager.getSessionId()}.session.md`);
		expect(existsSync(memory)).toBe(true);
		const lines = readFileSync(memory, "utf8")
			.split("\n")
			.filter((line) => line.startsWith("- "));
		expect(lines.length).toBeGreaterThan(0);
		expect(lines[0]).toMatch(/^- \S+Z \[short \d+\.\dk@\d+\.\dk \S+\.\.\S+ n=\d+ extract\] .*\$ npm test/);

		const compacted = await harness.session.compact();
		// The rolled-away check still counts in the ledger.
		expect((compacted.details as Ledger).done).toContain("passed: `npm test`");

		const reinjected = harness.sessionManager
			.getBranch()
			.filter((entry) => entry.type === "custom_message" && entry.customType === "rolling-memory");
		expect(reinjected).toHaveLength(1);
		expect(JSON.stringify(reinjected[0])).toContain(MEMORY_PREFIX);
		expect(JSON.stringify(harness.session.messages)).toContain("$ npm test");
	});
});
