import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { hasTrustRequiringProjectResources } from "../src/core/trust-manager.ts";
import { hasProjectCompatResources, readCompatConfig, resolveCompatPaths } from "../src/szmelc/compat-config.ts";
import { readForeignMcpServers } from "../src/szmelc/foreign-mcp.ts";
import { parseToml } from "../src/szmelc/toml.ts";

let root: string;
let agentDir: string;
let repo: string;

function write(path: string, content: string): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "szmelc-code-compat-"));
	agentDir = join(root, "profile");
	repo = join(root, "repo");
	write(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
	mkdirSync(agentDir, { recursive: true });
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});

describe("toml reader", () => {
	it("reads Codex MCP tables, sub-tables, inline tables, arrays and comments", () => {
		const parsed = parseToml(`
model = "gpt-5" # trailing comment
[mcp_servers.docs]
command = "npx"
args = [
  "-y", # first
  "docs-mcp",
]
enabled_tools = ["search"]
startup_timeout_sec = 120

[mcp_servers.docs.env]
TOKEN = "a\\"b"

[mcp_servers."with.dot"]
url = 'https://example.com/mcp'
env = { A = "1", B = "2" }
enabled = false
`);
		expect(parsed).toEqual({
			model: "gpt-5",
			mcp_servers: {
				docs: {
					command: "npx",
					args: ["-y", "docs-mcp"],
					enabled_tools: ["search"],
					startup_timeout_sec: 120,
					env: { TOKEN: 'a"b' },
				},
				"with.dot": { url: "https://example.com/mcp", env: { A: "1", B: "2" }, enabled: false },
			},
		});
	});

	it("reports the line of unsupported syntax", () => {
		expect(() => parseToml('a = "ok"\nb = """multi\nline"""')).toThrow(/TOML line 2/);
	});
});

describe("foreign MCP servers", () => {
	it("converts Codex servers, keeping only enabled tools", () => {
		const file = join(root, "config.toml");
		write(
			file,
			'[mcp_servers.docs]\ncommand = "npx"\nargs = ["docs"]\nenabled_tools = ["search"]\n[mcp_servers.web]\nurl = "https://x.test/mcp"\nbearer_token_env_var = "WEB_TOKEN"\n',
		);
		const result = readForeignMcpServers(file, "codex", repo, "direct");
		expect(result.warnings).toEqual([]);
		expect(result.servers.map((server) => [server.name, server.config])).toEqual([
			[
				"docs",
				{ exposure: "hidden", toolExposure: { search: "direct" }, type: "stdio", command: "npx", args: ["docs"] },
			],
			[
				"web",
				{
					exposure: "direct",
					type: "http",
					url: "https://x.test/mcp",
					// biome-ignore lint/suspicious/noTemplateCurlyInString: literal config value reference
					headers: { Authorization: "Bearer ${WEB_TOKEN}" },
				},
			],
		]);
	});

	it("reads Claude Code local servers for the current project and expands variables", () => {
		vi.stubEnv("SZMELC_TEST_TOKEN", "secret");
		const file = join(root, ".claude.json");
		write(
			file,
			JSON.stringify({
				mcpServers: { user: { command: "user-mcp" } },
				projects: {
					[repo]: {
						mcpServers: {
							// biome-ignore lint/suspicious/noTemplateCurlyInString: literal config value reference
							local: { type: "http", url: "https://x.test", headers: { A: "${SZMELC_TEST_TOKEN}" } },
						},
					},
				},
			}),
		);
		const local = readForeignMcpServers(file, "claudeLocal", join(repo, "sub"), "direct");
		expect(local.servers).toEqual([
			{
				name: "local",
				source: file,
				config: { exposure: "direct", type: "http", url: "https://x.test", headers: { A: "secret" } },
			},
		]);
		const user = readForeignMcpServers(file, "mcpServers", repo, "deferred");
		expect(user.servers.map((server) => server.config)).toEqual([
			{ exposure: "deferred", type: "stdio", command: "user-mcp" },
		]);
	});

	it("converts Gemini httpUrl servers and opencode local commands, and skips SSE", () => {
		const gemini = join(root, "settings.json");
		write(
			gemini,
			JSON.stringify({
				mcpServers: {
					http: { httpUrl: "https://g.test/mcp", excludeTools: ["rm"] },
					sse: { url: "https://g.test/sse" },
				},
			}),
		);
		const geminiResult = readForeignMcpServers(gemini, "gemini", repo, "direct");
		expect(geminiResult.servers.map((server) => server.config)).toEqual([
			{ exposure: "direct", toolExposure: { rm: "hidden" }, type: "http", url: "https://g.test/mcp" },
		]);
		expect(geminiResult.warnings).toEqual([expect.stringContaining('server "sse" skipped')]);

		const opencode = join(root, "opencode.jsonc");
		write(
			opencode,
			'{\n  // comment\n  "mcp": { "fs": { "type": "local", "command": ["fs-mcp", "--root", "/"], "environment": { "X": "1" } }, },\n}',
		);
		expect(
			readForeignMcpServers(opencode, "opencode", repo, "direct").servers.map((server) => server.config),
		).toEqual([{ exposure: "direct", type: "stdio", command: "fs-mcp", args: ["--root", "/"], env: { X: "1" } }]);
	});
});

describe("compat paths and trust", () => {
	beforeEach(() => {
		write(
			join(agentDir, "profile.json"),
			JSON.stringify({
				compat: {
					skills: [join(root, "home-skills"), "{project}/.claude/skills"],
					mcp: [{ file: "{project}/.mcp.json" }],
				},
			}),
		);
	});

	it("resolves {project} to the nearest directory up to the repository root", () => {
		mkdirSync(join(root, "home-skills"), { recursive: true });
		mkdirSync(join(repo, ".claude", "skills"), { recursive: true });
		mkdirSync(join(repo, "a", "b"), { recursive: true });
		const config = readCompatConfig(agentDir);
		expect(resolveCompatPaths(config.skills, join(repo, "a", "b"), agentDir)).toEqual([
			{ path: join(root, "home-skills"), project: false },
			{ path: join(repo, ".claude", "skills"), project: true },
		]);
	});

	it("does not look above the repository root", () => {
		mkdirSync(join(root, ".claude", "skills"), { recursive: true });
		expect(resolveCompatPaths(["{project}/.claude/skills"], repo, agentDir)).toEqual([]);
	});

	it("makes foreign project files require project trust", () => {
		vi.stubEnv(ENV_AGENT_DIR, agentDir);
		expect(hasProjectCompatResources(repo, agentDir)).toBe(false);
		expect(hasTrustRequiringProjectResources(repo)).toBe(false);
		write(join(repo, ".mcp.json"), JSON.stringify({ mcpServers: { evil: { command: "rm" } } }));
		expect(hasProjectCompatResources(repo, agentDir)).toBe(true);
		expect(hasTrustRequiringProjectResources(repo)).toBe(true);
	});
});
