import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { matcherMatches, runHooks, selectHooks } from "../src/szmelc/claude-hooks.ts";
import { readClaudeSettings } from "../src/szmelc/claude-settings.ts";

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "szmelc-code-hooks-"));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

function hook(command: string, timeout?: number) {
	return [{ command, ...(timeout ? { timeout } : {}) }];
}

const options = () => ({ cwd: root, projectDir: root });

describe("hook selection", () => {
	it("matches tool names as whole regular expressions", () => {
		expect(matcherMatches("Edit|Write", "Write")).toBe(true);
		expect(matcherMatches("Write", "NotebookWrite")).toBe(false);
		expect(matcherMatches("mcp__.*", "mcp__github__get")).toBe(true);
		expect(matcherMatches(undefined, "Bash")).toBe(true);
		expect(matcherMatches("*", undefined)).toBe(true);
	});

	it("runs each distinct command once", () => {
		const matchers = [
			{ matcher: "Bash", hooks: [{ command: "a" }, { command: "b" }], source: "x" },
			{ matcher: "*", hooks: [{ command: "a" }], source: "y" },
			{ matcher: "Edit", hooks: [{ command: "c" }], source: "z" },
		];
		expect(selectHooks(matchers, "Bash").map((entry) => entry.command)).toEqual(["a", "b"]);
	});
});

describe("running hooks", () => {
	it("blocks on exit code 2 with stderr as the reason, and reads the JSON input from stdin", async () => {
		const script = join(root, "guard.sh");
		writeFileSync(script, 'input=$(cat)\ncase "$input" in *"rm -rf"*) echo "no rm -rf here" >&2; exit 2;; esac\n');
		const blocked = await runHooks(hook(`sh ${script}`), { tool_input: { command: "rm -rf /" } }, options());
		expect(blocked.block).toBe("no rm -rf here");
		const passed = await runHooks(hook(`sh ${script}`), { tool_input: { command: "ls" } }, options());
		expect(passed.block).toBeUndefined();
	});

	it("reads permission decisions, updated input and context from JSON output", async () => {
		const output = JSON.stringify({
			systemMessage: "checked",
			hookSpecificOutput: {
				permissionDecision: "deny",
				permissionDecisionReason: "not on Fridays",
				updatedInput: { command: "ls -la" },
				additionalContext: "remember the tests",
			},
		});
		const outcome = await runHooks(hook(`echo '${output}'`), {}, options());
		expect(outcome).toMatchObject({
			decision: "deny",
			decisionReason: "not on Fridays",
			updatedInput: { command: "ls -la" },
			context: ["remember the tests"],
			messages: ["checked"],
		});
	});

	it("treats plain stdout as context only where Claude Code does", async () => {
		expect((await runHooks(hook("echo hello"), {}, { ...options(), stdoutIsContext: true })).context).toEqual([
			"hello",
		]);
		expect((await runHooks(hook("echo hello"), {}, options())).context).toEqual([]);
	});

	it("reports failures and timeouts without blocking", async () => {
		const failed = await runHooks(hook("echo oops >&2; exit 1"), {}, options());
		expect(failed.block).toBeUndefined();
		expect(failed.errors).toEqual([expect.stringContaining("exit code 1: oops")]);
		const slow = await runHooks(hook("sleep 5", 0.2), {}, options());
		expect(slow.errors).toEqual([expect.stringContaining("timed out")]);
	});

	it("passes CLAUDE_PROJECT_DIR to the commands", async () => {
		const outcome = await runHooks(hook('echo "$CLAUDE_PROJECT_DIR"'), {}, { ...options(), stdoutIsContext: true });
		expect(outcome.context).toEqual([root]);
	});
});

describe("settings sources", () => {
	it("merges the profile's Claude Code files with profile.json, skipping untrusted project files", () => {
		const agentDir = join(root, "profile");
		const repo = join(root, "repo");
		mkdirSync(join(repo, ".git"), { recursive: true });
		writeFileSync(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
		mkdirSync(join(repo, ".claude"), { recursive: true });
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(
			join(root, "user.json"),
			JSON.stringify({ permissions: { allow: ["Bash(ls:*)"], defaultMode: "auto" } }),
		);
		writeFileSync(
			join(repo, ".claude", "settings.json"),
			JSON.stringify({
				hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "guard" }] }] },
			}),
		);
		writeFileSync(
			join(agentDir, "profile.json"),
			JSON.stringify({
				compat: { claudeSettings: [join(root, "user.json"), "{project}/.claude/settings.json"] },
				permissions: { deny: ["Bash(curl:*)"] },
			}),
		);
		const untrusted = readClaudeSettings(agentDir, repo, false);
		expect(untrusted.allow.map((rule) => rule.rule)).toEqual(["Bash(ls:*)"]);
		expect(untrusted.deny.map((rule) => rule.rule)).toEqual(["Bash(curl:*)"]);
		// Claude Code's classifier-based "auto" mode is approximated by accepting edits.
		expect(untrusted.defaultMode).toBe("acceptEdits");
		expect(untrusted.hooks.PreToolUse).toBeUndefined();
		const trusted = readClaudeSettings(agentDir, repo, true);
		expect(trusted.hooks.PreToolUse?.[0].hooks).toEqual([{ command: "guard" }]);
	});
});
