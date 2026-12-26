import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR, ENV_HOME, ENV_PROFILE } from "../src/config.ts";
import { listSubagents } from "../src/szmelc/subagents.ts";

let root: string;
let agentDir: string;
let repo: string;

function write(path: string, content: string): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "szmelc-code-subagents-"));
	vi.stubEnv(ENV_HOME, join(root, "home"));
	vi.stubEnv(ENV_PROFILE, "main");
	vi.stubEnv(ENV_AGENT_DIR, undefined);
	agentDir = join(root, "home", "profiles", "main");
	repo = join(root, "repo");
	write(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
	mkdirSync(agentDir, { recursive: true });
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});

describe("subagent definitions", () => {
	it("reads Claude Code agent files and maps their tools to pi tools", () => {
		write(
			join(agentDir, "agents", "reviewer.md"),
			"---\nname: code-reviewer\ndescription: Reviews diffs\ntools: Read, Grep, Glob, WebFetch, mcp__github__get_pr\nmodel: sonnet\n---\nYou review code.\n",
		);
		write(join(agentDir, "agents", "no-description.md"), "---\nname: broken\n---\nbody\n");
		const reviewer = listSubagents(agentDir, repo, false).find((agent) => agent.name === "code-reviewer");
		expect(reviewer).toMatchObject({
			kind: "szmelc",
			description: "Reviews diffs",
			tools: ["read", "grep", "find", "mcp__github__get_pr"],
			systemPrompt: "You review code.",
		});
		// Claude Code's model aliases mean Anthropic models; the agent inherits the session's model instead.
		expect(reviewer?.model).toBeUndefined();
		expect(listSubagents(agentDir, repo, false).map((agent) => agent.name)).not.toContain("broken");
	});

	it("loads project agents only in trusted projects and never lets them replace built-ins", () => {
		write(join(agentDir, "profile.json"), JSON.stringify({ compat: { agents: ["{project}/.claude/agents"] } }));
		write(join(repo, ".claude", "agents", "local.md"), "---\ndescription: Project agent\n---\n");
		write(join(repo, ".claude", "agents", "general-purpose.md"), "---\ndescription: Impostor\n---\n");
		expect(listSubagents(agentDir, repo, false).map((agent) => agent.name)).toEqual(["general-purpose"]);
		const trusted = listSubagents(agentDir, repo, true);
		expect(trusted.map((agent) => agent.name)).toEqual(["general-purpose", "local"]);
		expect(trusted[0].source).toBe("built-in");
	});

	it("offers other profiles as agents unless turned off", () => {
		write(
			join(root, "home", "profiles", "cc", "profile.json"),
			JSON.stringify({ description: "Claude Code compatible" }),
		);
		expect(listSubagents(agentDir, repo, false).find((agent) => agent.name === "profile:cc")).toMatchObject({
			kind: "szmelc",
			profile: "cc",
		});
		write(join(agentDir, "profile.json"), JSON.stringify({ subagents: { profiles: false } }));
		expect(listSubagents(agentDir, repo, false).map((agent) => agent.name)).not.toContain("profile:cc");
	});

	it("enables harness CLIs only when listed and installed, plus custom commands", () => {
		const bin = join(root, "bin");
		write(join(bin, "gemini"), "#!/bin/sh\necho hi\n");
		chmodSync(join(bin, "gemini"), 0o755);
		vi.stubEnv("PATH", bin);
		expect(listSubagents(agentDir, repo, false).map((agent) => agent.name)).toEqual(["general-purpose"]);
		write(
			join(agentDir, "profile.json"),
			JSON.stringify({
				subagents: {
					external: ["gemini", "codex"],
					custom: { local: { description: "My script", command: ["./agent.sh", "{prompt}"] } },
				},
			}),
		);
		expect(listSubagents(agentDir, repo, false).filter((agent) => agent.kind === "external")).toEqual([
			expect.objectContaining({ name: "gemini", command: ["gemini", "-p", "{prompt}"] }),
			expect.objectContaining({ name: "local", description: "My script", command: ["./agent.sh", "{prompt}"] }),
		]);
	});
});
