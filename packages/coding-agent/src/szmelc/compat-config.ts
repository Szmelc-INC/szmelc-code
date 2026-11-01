// The `compat` section of profile.json: which skills, prompts and MCP servers of other harnesses a profile reads.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import chalk from "chalk";
import { findGitPaths } from "../core/footer-data-provider.ts";
import type { McpExposure } from "../core/mcp-servers.ts";
import { canonicalizePath, pathsEqual, resolvePath } from "../utils/paths.ts";
import { readProfileManifest } from "./profile-manifest.ts";

/** File formats of other harnesses' MCP server lists. */
/** `claudeLocal` reads the servers ~/.claude.json keeps for the current project (`claude mcp add`, local scope). */
export type ForeignMcpFormat = "mcpServers" | "claudeLocal" | "gemini" | "codex" | "opencode";

/** One file of MCP servers to read. */
export interface CompatMcpSource {
	file: string;
	format: ForeignMcpFormat;
}

/** The parsed compat section; paths may start with `~` or `{project}`, or be relative to the profile. */
export interface CompatConfig {
	skills: string[];
	prompts: string[];
	mcp: CompatMcpSource[];
	/** Claude Code settings files (permissions, hooks), lowest priority first: user, project, local. */
	claudeSettings: string[];
	/** Directories of Claude Code subagent definitions (`<name>.md`). */
	agents: string[];
	/** Exposure of tools from foreign servers, unless a server's own config says otherwise. Default: direct. */
	mcpExposure: McpExposure;
}

/** A compat path resolved to an existing file or directory. */
export interface ResolvedCompatPath {
	path: string;
	/** True for `{project}` paths, which load only in trusted projects. */
	project: boolean;
}

const PROJECT_PREFIX = "{project}/";
const MCP_FORMATS: readonly string[] = [
	"mcpServers",
	"claudeLocal",
	"gemini",
	"codex",
	"opencode",
] satisfies ForeignMcpFormat[];
const EXPOSURES: readonly string[] = ["codemode", "deferred", "direct", "hidden"] satisfies McpExposure[];

/** Read the compat section of the profile in agentDir; invalid entries warn and are dropped. */
export function readCompatConfig(agentDir: string): CompatConfig {
	const raw = readProfileManifest(agentDir).compat ?? {};
	const warnings: string[] = [];
	const strings = (key: string): string[] => {
		const value = raw[key];
		if (value === undefined) return [];
		if (Array.isArray(value) && value.every((entry) => typeof entry === "string")) return value;
		warnings.push(key);
		return [];
	};
	const mcp: CompatMcpSource[] = [];
	for (const entry of Array.isArray(raw.mcp) ? raw.mcp : []) {
		const file = typeof entry === "string" ? entry : isRecord(entry) ? entry.file : undefined;
		const format = isRecord(entry) && entry.format !== undefined ? entry.format : "mcpServers";
		if (typeof file === "string" && typeof format === "string" && MCP_FORMATS.includes(format)) {
			mcp.push({ file, format: format as ForeignMcpFormat });
		} else {
			warnings.push(`mcp entry ${JSON.stringify(entry)}`);
		}
	}
	if (raw.mcp !== undefined && !Array.isArray(raw.mcp)) warnings.push("mcp");
	const exposure = raw.mcpExposure;
	if (exposure !== undefined && (typeof exposure !== "string" || !EXPOSURES.includes(exposure))) {
		warnings.push("mcpExposure");
	}
	if (warnings.length > 0) {
		console.error(
			chalk.yellow(`Warning: Ignoring invalid compat ${warnings.join(", ")} in ${agentDir}/profile.json`),
		);
	}
	return {
		skills: strings("skills"),
		prompts: strings("prompts"),
		mcp,
		claudeSettings: strings("claudeSettings"),
		agents: strings("agents"),
		mcpExposure: typeof exposure === "string" && EXPOSURES.includes(exposure) ? (exposure as McpExposure) : "direct",
	};
}

/**
 * Resolve compat paths to the ones that exist. `{project}/x` resolves to the nearest directory with `x`,
 * from cwd up to the repository root (outside a repository: cwd only), never the home directory itself,
 * whose `.claude` or `.codex` is the user's own configuration rather than a project's.
 */
export function resolveCompatPaths(entries: string[], cwd: string, agentDir: string): ResolvedCompatPath[] {
	const resolved: ResolvedCompatPath[] = [];
	for (const entry of entries) {
		if (entry.startsWith(PROJECT_PREFIX)) {
			const relativePath = entry.slice(PROJECT_PREFIX.length);
			const root = getProjectRoots(cwd).find((dir) => existsSync(resolvePath(relativePath, dir)));
			if (root !== undefined) resolved.push({ path: resolvePath(relativePath, root), project: true });
		} else {
			const path = resolvePath(entry, agentDir);
			if (existsSync(path)) resolved.push({ path, project: false });
		}
	}
	return resolved;
}

/** Directories `{project}` may stand for, nearest first. */
export function getProjectRoots(cwd: string): string[] {
	const home = canonicalizePath(homedir());
	const start = canonicalizePath(resolvePath(cwd));
	const repoRoot = findGitPaths(start)?.repoDir;
	const roots: string[] = [];
	let dir = start;
	while (!pathsEqual(dir, home)) {
		roots.push(dir);
		if (repoRoot === undefined || pathsEqual(dir, repoRoot)) break;
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	return roots;
}

/**
 * Whether the active profile reads foreign project files in cwd (`.claude/skills`, `.mcp.json`, ...).
 * They need project trust like `.szmelc/` resources: an MCP server entry runs a command.
 */
export function hasProjectCompatResources(cwd: string, agentDir: string): boolean {
	const config = readCompatConfig(agentDir);
	const entries = [
		...config.skills,
		...config.prompts,
		...config.mcp.map((source) => source.file),
		...config.claudeSettings,
		...config.agents,
	];
	return resolveCompatPaths(
		entries.filter((entry) => entry.startsWith(PROJECT_PREFIX)),
		cwd,
		agentDir,
	).some((path) => path.project);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
