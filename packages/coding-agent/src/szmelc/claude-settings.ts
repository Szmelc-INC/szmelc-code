// Permissions and hooks in Claude Code's settings format, merged from the files a profile names and its profile.json.
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { stripJsonComments } from "../utils/json.ts";
import { stripBom } from "../utils/text.ts";
import { readCompatConfig, resolveCompatPaths } from "./compat-config.ts";
import { PROFILE_MANIFEST_FILE, readProfileManifest } from "./profile-manifest.ts";

/** Claude Code's permission modes. */
export type PermissionMode = "default" | "acceptEdits" | "plan" | "bypassPermissions";

export const PERMISSION_MODES: readonly PermissionMode[] = ["default", "acceptEdits", "plan", "bypassPermissions"];

/** A permission rule such as `Bash(npm test:*)`, with the directory its relative paths start from. */
export interface PermissionRule {
	rule: string;
	baseDir: string;
	source: string;
}

/** One `{ type: "command" }` hook. */
export interface HookCommand {
	command: string;
	/** Seconds. Default: 60. */
	timeout?: number;
}

/** Hooks that run for events whose tool name (or source) matches `matcher`. */
export interface HookMatcher {
	matcher?: string;
	hooks: HookCommand[];
	source: string;
}

/** Everything read from the settings sources, lowest priority first. */
export interface ClaudeSettings {
	allow: PermissionRule[];
	ask: PermissionRule[];
	deny: PermissionRule[];
	/** From the highest-priority source that sets it. */
	defaultMode?: PermissionMode;
	additionalDirectories: string[];
	hooks: Record<string, HookMatcher[]>;
	/** Whether any source declared permissions, which turns permission checks on. */
	hasPermissions: boolean;
	warnings: string[];
}

/**
 * Read the profile's Claude Code settings: the `compat.claudeSettings` files (user, project, local)
 * and then the `permissions` and `hooks` of profile.json itself. Project files are read only when
 * `projectTrusted`, because their hooks run commands.
 */
export function readClaudeSettings(agentDir: string, cwd: string, projectTrusted: boolean): ClaudeSettings {
	const settings: ClaudeSettings = {
		allow: [],
		ask: [],
		deny: [],
		additionalDirectories: [],
		hooks: {},
		hasPermissions: false,
		warnings: [],
	};
	const files = resolveCompatPaths(readCompatConfig(agentDir).claudeSettings, cwd, agentDir);
	for (const file of files) {
		if (file.project && !projectTrusted) continue;
		const data = readJsonObject(file.path, settings.warnings);
		if (data) mergeSettings(settings, data, file.path, settingsBaseDir(file.path));
	}
	const manifest = readProfileManifest(agentDir);
	mergeSettings(
		settings,
		{ permissions: manifest.permissions, hooks: manifest.hooks },
		join(agentDir, PROFILE_MANIFEST_FILE),
		cwd,
	);
	return settings;
}

// Claude Code resolves "/path" rules from a project's settings against the project, not its .claude folder.
function settingsBaseDir(file: string): string {
	const dir = dirname(file);
	return basename(dir) === ".claude" ? dirname(dir) : dir;
}

function readJsonObject(path: string, warnings: string[]): Record<string, unknown> | undefined {
	try {
		const data: unknown = JSON.parse(stripJsonComments(stripBom(readFileSync(path, "utf-8"))));
		if (isRecord(data)) return data;
		warnings.push(`${path}: not a JSON object`);
	} catch (error) {
		warnings.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
	}
	return undefined;
}

function mergeSettings(settings: ClaudeSettings, data: Record<string, unknown>, source: string, baseDir: string): void {
	const permissions = data.permissions;
	if (isRecord(permissions)) {
		settings.hasPermissions = true;
		for (const kind of ["allow", "ask", "deny"] as const) {
			for (const rule of strings(permissions[kind])) settings[kind].push({ rule, baseDir, source });
		}
		// Claude Code's "auto" mode approves safe actions with a classifier; accepting edits is the closest mode here.
		const mode = permissions.defaultMode === "auto" ? "acceptEdits" : permissions.defaultMode;
		if (typeof mode === "string" && (PERMISSION_MODES as readonly string[]).includes(mode)) {
			settings.defaultMode = mode as PermissionMode;
		}
		settings.additionalDirectories.push(...strings(permissions.additionalDirectories));
	}
	const hooks = data.hooks;
	if (isRecord(hooks)) {
		for (const [event, matchers] of Object.entries(hooks)) {
			const list = settings.hooks[event] ?? [];
			for (const matcher of Array.isArray(matchers) ? matchers : []) {
				const parsed = parseMatcher(matcher, source);
				if (parsed) list.push(parsed);
				else settings.warnings.push(`${source}: invalid ${event} hook entry`);
			}
			if (list.length > 0) settings.hooks[event] = list;
		}
	}
}

function parseMatcher(value: unknown, source: string): HookMatcher | undefined {
	if (!isRecord(value) || !Array.isArray(value.hooks)) return undefined;
	const hooks: HookCommand[] = [];
	for (const hook of value.hooks) {
		// Only command hooks exist outside Claude Code; prompt-based hooks need its own model.
		if (isRecord(hook) && hook.type === "command" && typeof hook.command === "string") {
			hooks.push({ command: hook.command, ...(typeof hook.timeout === "number" ? { timeout: hook.timeout } : {}) });
		}
	}
	return { matcher: typeof value.matcher === "string" ? value.matcher : undefined, hooks, source };
}

function strings(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
