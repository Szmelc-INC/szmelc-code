// Agents a session can delegate to: Claude Code style markdown agents, other szmelc-code profiles, and other harnesses' CLIs.
import { accessSync, constants, readdirSync, readFileSync } from "node:fs";
import { basename, delimiter, join } from "node:path";
import { CONFIG_DIR_NAME, getActiveProfile } from "../config.ts";
import { parseFrontmatter } from "../utils/frontmatter.ts";
import { readCompatConfig, resolveCompatPaths } from "./compat-config.ts";
import { readProfileManifest } from "./profile-manifest.ts";
import { listProfiles } from "./profiles.ts";

/** An agent: either a child szmelc-code process or another harness's CLI. */
export interface SubagentDefinition {
	name: string;
	description: string;
	kind: "szmelc" | "external";
	/** szmelc-code agents: the profile the child runs with; undefined means the current profile and model. */
	profile?: string;
	/** szmelc-code agents: instructions appended to the child's system prompt. */
	systemPrompt?: string;
	/** szmelc-code agents: pi tool names; undefined means the profile's tools. */
	tools?: string[];
	/** szmelc-code agents: `provider/model`. */
	model?: string;
	/** External agents: the command and arguments, with `{prompt}` where the task goes. */
	command?: string[];
	source: string;
}

/** Non-interactive invocations of known harness CLIs, as their `--help` documents them. */
export const HARNESS_AGENTS: Readonly<Record<string, { description: string; command: string[] }>> = {
	claude: { description: "Claude Code CLI (uses your Claude plan or API key)", command: ["claude", "-p", "{prompt}"] },
	codex: { description: "OpenAI Codex CLI", command: ["codex", "exec", "{prompt}"] },
	gemini: { description: "Gemini CLI", command: ["gemini", "-p", "{prompt}"] },
	qwen: { description: "Qwen Code CLI", command: ["qwen", "-p", "{prompt}"] },
	opencode: { description: "opencode CLI", command: ["opencode", "run", "{prompt}"] },
	pi: { description: "pi coding agent", command: ["pi", "-p", "{prompt}"] },
	droid: { description: "Factory Droid CLI", command: ["droid", "exec", "{prompt}"] },
	copilot: { description: "GitHub Copilot CLI", command: ["copilot", "-p", "{prompt}"] },
	grok: { description: "Grok CLI", command: ["grok", "-p", "{prompt}"] },
	agy: { description: "Antigravity CLI", command: ["agy", "-p", "{prompt}"] },
	jcode: { description: "jcode", command: ["jcode", "run", "{prompt}"] },
};

export const GENERAL_PURPOSE_AGENT: SubagentDefinition = {
	name: "general-purpose",
	description: "A szmelc-code agent with the current profile, model and tools, for searches and independent subtasks",
	kind: "szmelc",
	source: "built-in",
};

// Claude Code tool names in agent files, as pi tools. Tools pi lacks (WebFetch, TodoWrite, ...) are dropped.
const PI_TOOL_NAMES: Record<string, string> = {
	Read: "read",
	Write: "write",
	Edit: "edit",
	MultiEdit: "edit",
	Bash: "bash",
	Grep: "grep",
	Glob: "find",
	LS: "ls",
};

/**
 * Every agent the profile offers in cwd: general-purpose, markdown agents from the profile's `agents/`,
 * the project's `.szmelc/agents/` and `compat.agents` (project ones only when trusted), other profiles
 * unless `subagents.profiles` is false, and the harness CLIs `subagents.external` enables.
 */
export function listSubagents(agentDir: string, cwd: string, projectTrusted: boolean): SubagentDefinition[] {
	const agents = [GENERAL_PURPOSE_AGENT];
	const dirs = resolveCompatPaths(
		[join(agentDir, "agents"), `{project}/${CONFIG_DIR_NAME}/agents`, ...readCompatConfig(agentDir).agents],
		cwd,
		agentDir,
	);
	for (const dir of dirs) {
		if (dir.project && !projectTrusted) continue;
		agents.push(...readMarkdownAgents(dir.path));
	}
	const config = readSubagentsConfig(agentDir);
	if (config.profiles) {
		const current = getActiveProfile().name;
		for (const profile of listProfiles()) {
			if (profile.name === current) continue;
			agents.push({
				name: `profile:${profile.name}`,
				description: `szmelc-code with the ${profile.name} profile${profile.description ? `: ${profile.description}` : ""}`,
				kind: "szmelc",
				profile: profile.name,
				source: profile.dir,
			});
		}
	}
	for (const name of config.external) {
		const known = HARNESS_AGENTS[name];
		if (known && isOnPath(known.command[0])) {
			agents.push({
				name,
				description: known.description,
				kind: "external",
				command: known.command,
				source: "built-in",
			});
		}
	}
	for (const [name, custom] of Object.entries(config.custom)) {
		agents.push({
			name,
			description: custom.description,
			kind: "external",
			command: custom.command,
			source: agentDir,
		});
	}
	// The first definition of a name wins: project agents cannot replace general-purpose.
	const seen = new Set<string>();
	return agents.filter((agent) => !seen.has(agent.name) && seen.add(agent.name));
}

/** Read `<name>.md` agent files in Claude Code's format: name, description, tools and model in frontmatter. */
export function readMarkdownAgents(dir: string): SubagentDefinition[] {
	let files: string[];
	try {
		files = readdirSync(dir).filter((file) => file.endsWith(".md"));
	} catch {
		return [];
	}
	const agents: SubagentDefinition[] = [];
	for (const file of files.sort()) {
		const path = join(dir, file);
		let parsed: { frontmatter: Record<string, unknown>; body: string };
		try {
			parsed = parseFrontmatter(readFileSync(path, "utf-8"));
		} catch {
			continue;
		}
		const { frontmatter, body } = parsed;
		const description = typeof frontmatter.description === "string" ? frontmatter.description : undefined;
		if (!description) continue;
		agents.push({
			name: typeof frontmatter.name === "string" ? frontmatter.name : basename(file, ".md"),
			description,
			kind: "szmelc",
			systemPrompt: body.trim() || undefined,
			tools: toPiTools(frontmatter.tools),
			model: toModel(frontmatter.model),
			source: path,
		});
	}
	return agents;
}

function toPiTools(value: unknown): string[] | undefined {
	const names =
		typeof value === "string"
			? value.split(",")
			: Array.isArray(value)
				? value.filter((v) => typeof v === "string")
				: [];
	const tools = names
		.map((name) => name.trim())
		.map((name) => PI_TOOL_NAMES[name] ?? (name.startsWith("mcp__") ? name : undefined))
		.filter((name): name is string => name !== undefined);
	return tools.length > 0 ? [...new Set(tools)] : undefined;
}

// Claude Code's aliases (sonnet, opus, haiku, inherit) name Anthropic models; agents then use the session's model.
function toModel(value: unknown): string | undefined {
	return typeof value === "string" && value.includes("/") ? value : undefined;
}

interface SubagentsConfig {
	profiles: boolean;
	external: string[];
	custom: Record<string, { description: string; command: string[] }>;
}

/** profile.json `subagents`: `profiles` (default true), `external` (harness names or "*"), `custom` commands. */
function readSubagentsConfig(agentDir: string): SubagentsConfig {
	const raw = readProfileManifest(agentDir).subagents ?? {};
	const external =
		raw.external === "*"
			? Object.keys(HARNESS_AGENTS)
			: Array.isArray(raw.external)
				? raw.external.filter((name): name is string => typeof name === "string")
				: [];
	const custom: SubagentsConfig["custom"] = {};
	const rawCustom = raw.custom;
	if (typeof rawCustom === "object" && rawCustom !== null && !Array.isArray(rawCustom)) {
		for (const [name, entry] of Object.entries(rawCustom as Record<string, unknown>)) {
			if (typeof entry !== "object" || entry === null) continue;
			const { description, command } = entry as { description?: unknown; command?: unknown };
			if (Array.isArray(command) && command.length > 0 && command.every((part) => typeof part === "string")) {
				custom[name] = { description: typeof description === "string" ? description : name, command };
			}
		}
	}
	return { profiles: raw.profiles !== false, external, custom };
}

function isOnPath(command: string): boolean {
	for (const dir of (process.env.PATH ?? "").split(delimiter)) {
		if (!dir) continue;
		try {
			accessSync(join(dir, command), constants.X_OK);
			return true;
		} catch {
			// Not in this directory.
		}
	}
	return false;
}
