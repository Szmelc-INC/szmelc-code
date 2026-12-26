import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadProjectContextFiles } from "../src/core/resource-loader.ts";
import { findImportReferences } from "../src/szmelc/context-imports.ts";

let root: string;
let agentDir: string;
let repo: string;

function write(path: string, content: string): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
}

function loadedPaths(cwd = repo): string[] {
	return loadProjectContextFiles({ cwd, agentDir }).map((file) => file.path);
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "szmelc-code-context-"));
	agentDir = join(root, "profile");
	repo = join(root, "repo");
	mkdirSync(agentDir, { recursive: true });
	// A minimal git repository, so project imports are confined to it.
	write(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe("context files from the profile manifest", () => {
	it("keeps pi's default names and first-match rule without a manifest", () => {
		write(join(repo, "AGENTS.md"), "agents");
		write(join(repo, "CLAUDE.md"), "claude");
		expect(loadedPaths()).toEqual([join(repo, "AGENTS.md")]);
	});

	it("loads only the file names the profile names", () => {
		write(join(agentDir, "profile.json"), JSON.stringify({ contextFiles: ["GEMINI.md"] }));
		write(join(repo, "AGENTS.md"), "agents");
		write(join(repo, "GEMINI.md"), "gemini");
		expect(loadedPaths()).toEqual([join(repo, "GEMINI.md")]);
	});

	it("loads every matching file per directory in all mode, plus global context directories", () => {
		const claudeHome = join(root, "claude-home");
		write(
			join(agentDir, "profile.json"),
			JSON.stringify({
				contextFiles: ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"],
				contextFileMode: "all",
				globalContextDirs: [claudeHome],
			}),
		);
		write(join(claudeHome, "CLAUDE.md"), "user memory");
		write(join(repo, "CLAUDE.md"), "project");
		write(join(repo, ".claude", "CLAUDE.md"), "project in .claude");
		write(join(repo, "CLAUDE.local.md"), "local");
		expect(loadedPaths()).toEqual([
			join(claudeHome, "CLAUDE.md"),
			join(repo, "CLAUDE.md"),
			join(repo, ".claude", "CLAUDE.md"),
			join(repo, "CLAUDE.local.md"),
		]);
	});
});

describe("context imports", () => {
	beforeEach(() => {
		write(
			join(agentDir, "profile.json"),
			JSON.stringify({ contextFiles: ["CLAUDE.md"], contextImports: true, globalContextDirs: [join(root, "home")] }),
		);
	});

	it("finds references outside code and ignores e-mail addresses", () => {
		const content = "See @docs/rules.md. Mail me@example.com\n`@inline.md`\n```\n@fenced.md\n```\n@~/notes.md";
		expect(findImportReferences(content)).toEqual(["docs/rules.md", "~/notes.md"]);
	});

	it("loads imported files after their importer, recursively and once", () => {
		write(join(repo, "CLAUDE.md"), "@AGENTS.md and @docs/style.md");
		write(join(repo, "AGENTS.md"), "shared rules, see @docs/style.md");
		write(join(repo, "docs", "style.md"), "style");
		expect(loadedPaths()).toEqual([join(repo, "CLAUDE.md"), join(repo, "AGENTS.md"), join(repo, "docs", "style.md")]);
	});

	it("does not let a project file import files outside its repository", () => {
		write(join(root, "secret.txt"), "secret");
		write(join(repo, "CLAUDE.md"), "@../secret.txt");
		expect(loadedPaths()).toEqual([join(repo, "CLAUDE.md")]);
	});

	it("lets the user's global files import any path", () => {
		write(join(root, "home", "CLAUDE.md"), `@${join(root, "elsewhere.md")}`);
		write(join(root, "elsewhere.md"), "elsewhere");
		expect(loadedPaths()).toEqual([join(root, "home", "CLAUDE.md"), join(root, "elsewhere.md")]);
	});
});
