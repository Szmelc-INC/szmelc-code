import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PermissionMode, PermissionRule } from "../src/szmelc/claude-settings.ts";
import { fromClaudeToolInput, toClaudeToolCall } from "../src/szmelc/claude-tools.ts";
import {
	decidePermission,
	matchesCommand,
	parseRule,
	splitShellCommand,
	suggestRule,
} from "../src/szmelc/permission-rules.ts";

const cwd = "/work/repo";

function rules(...entries: string[]): PermissionRule[] {
	return entries.map((rule) => ({ rule, baseDir: cwd, source: "test" }));
}

function decide(
	toolName: string,
	input: Record<string, unknown>,
	options: { allow?: string[]; ask?: string[]; deny?: string[]; mode?: PermissionMode; extra?: string[] } = {},
) {
	return decidePermission(toClaudeToolCall(toolName, input), {
		cwd,
		mode: options.mode ?? "default",
		allow: rules(...(options.allow ?? [])),
		ask: rules(...(options.ask ?? [])),
		deny: rules(...(options.deny ?? [])),
		additionalDirectories: options.extra ?? [],
	});
}

describe("rule syntax", () => {
	it("parses tools with and without content", () => {
		expect(parseRule("Bash(npm test:*)")).toEqual({ tool: "Bash", content: "npm test:*" });
		expect(parseRule("mcp__github")).toEqual({ tool: "mcp__github" });
	});

	it("matches command prefixes, globs and exact commands", () => {
		expect(matchesCommand("npm test:*", "npm test")).toBe(true);
		expect(matchesCommand("npm test:*", "npm test --watch")).toBe(true);
		expect(matchesCommand("npm test:*", "npm testing")).toBe(false);
		expect(matchesCommand("git * main", "git push origin main")).toBe(true);
		expect(matchesCommand("ls", "ls -la")).toBe(false);
	});

	it("splits chained commands but not quoted text or redirections", () => {
		expect(splitShellCommand('npm test 2>&1 | tee "a && b" ; echo done && rm -rf x &')).toEqual([
			"npm test 2>&1",
			'tee "a && b"',
			"echo done",
			"rm -rf x",
		]);
	});
});

describe("decisions", () => {
	it("lets deny rules win, even over an allow for the same command", () => {
		expect(decide("bash", { command: "curl x" }, { allow: ["Bash"], deny: ["Bash(curl:*)"] }).kind).toBe("deny");
	});

	it("allows a chained command only when every part is allowed", () => {
		const allow = ["Bash(npm test:*)", "Bash(echo:*)"];
		expect(decide("bash", { command: "npm test && echo ok" }, { allow }).kind).toBe("allow");
		expect(decide("bash", { command: "npm test && rm -rf /" }, { allow }).kind).toBe("ask");
		expect(decide("bash", { command: "echo hi; curl evil" }, { allow, deny: ["Bash(curl:*)"] }).kind).toBe("deny");
	});

	it("asks for commands and edits in default mode but runs reads", () => {
		expect(decide("bash", { command: "ls" }).kind).toBe("ask");
		expect(decide("write", { path: "a.ts", content: "" }).kind).toBe("ask");
		expect(decide("read", { path: "/etc/hosts" }).kind).toBe("allow");
		expect(decide("grep", { pattern: "x" }).kind).toBe("allow");
	});

	it("applies path rules to every editing tool and resolves the path forms", () => {
		expect(
			decide("edit", { path: "src/a.ts", edits: [{ oldText: "a", newText: "b" }] }, { allow: ["Edit(src/**)"] })
				.kind,
		).toBe("allow");
		expect(decide("write", { path: "/work/repo/docs/a.md", content: "" }, { allow: ["Edit(/docs)"] }).kind).toBe(
			"allow",
		);
		expect(decide("read", { path: join(homedir(), ".ssh", "id_rsa") }, { deny: ["Read(~/.ssh/**)"] }).kind).toBe(
			"deny",
		);
		expect(decide("read", { path: "/etc/shadow" }, { deny: ["Read(//etc/shadow)"] }).kind).toBe("deny");
	});

	it("follows the modes", () => {
		const edit = { path: "src/a.ts", content: "" };
		expect(decide("write", edit, { mode: "acceptEdits" }).kind).toBe("allow");
		expect(decide("write", { path: "/elsewhere/a.ts", content: "" }, { mode: "acceptEdits" }).kind).toBe("ask");
		expect(
			decide("write", { path: "/shared/a.ts", content: "" }, { mode: "acceptEdits", extra: ["/shared"] }).kind,
		).toBe("allow");
		expect(decide("bash", { command: "ls" }, { mode: "acceptEdits" }).kind).toBe("ask");
		expect(decide("write", edit, { mode: "plan" }).kind).toBe("deny");
		expect(decide("read", edit, { mode: "plan" }).kind).toBe("allow");
		expect(decide("bash", { command: "rm -rf x" }, { mode: "bypassPermissions" }).kind).toBe("allow");
		expect(decide("bash", { command: "rm -rf x" }, { mode: "bypassPermissions", deny: ["Bash(rm:*)"] }).kind).toBe(
			"deny",
		);
	});

	it("matches MCP servers and single MCP tools", () => {
		expect(decide("mcp__github__get_issue", {}, { allow: ["mcp__github"] }).kind).toBe("allow");
		expect(decide("mcp__github__get_issue", {}, { allow: ["mcp__github__*"] }).kind).toBe("allow");
		expect(decide("mcp__github__delete_repo", {}, { allow: ["mcp__github__get_issue"] }).kind).toBe("ask");
		expect(decide("mcp__githubx__a", {}, { allow: ["mcp__github"] }).kind).toBe("ask");
	});

	it("suggests command families and directories for always-allow", () => {
		expect(suggestRule(toClaudeToolCall("bash", { command: "git status --short" }), cwd)).toBe("Bash(git status:*)");
		expect(suggestRule(toClaudeToolCall("bash", { command: "ls -la /tmp" }), cwd)).toBe("Bash(ls:*)");
		expect(suggestRule(toClaudeToolCall("write", { path: "src/lib/a.ts", content: "" }), cwd)).toBe(
			"Edit(src/lib/**)",
		);
	});
});

describe("tool mapping", () => {
	it("maps pi tools to Claude Code names and inputs and back", () => {
		expect(toClaudeToolCall("bash", { command: "ls", timeout: 5 })).toEqual({
			name: "Bash",
			input: { command: "ls", timeout: 5000 },
		});
		expect(toClaudeToolCall("edit", { path: "a", edits: [{ oldText: "x", newText: "y" }] })).toEqual({
			name: "Edit",
			input: { file_path: "a", old_string: "x", new_string: "y", replace_all: false },
		});
		expect(toClaudeToolCall("find", { pattern: "*.ts" }).name).toBe("Glob");
		expect(fromClaudeToolInput("bash", { command: "ls", timeout: 5 }, { command: "ls -la" })).toEqual({
			command: "ls -la",
			timeout: 5,
		});
		expect(
			fromClaudeToolInput("edit", { path: "a", edits: [] }, { file_path: "b", old_string: "x", new_string: "y" }),
		).toEqual({
			path: "b",
			edits: [{ oldText: "x", newText: "y" }],
		});
	});
});
