// The profile manifest: profile.json inside a profile directory, describing the profile and its context-file policy.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import chalk from "chalk";
import { resolvePath } from "../utils/paths.ts";
import { stripBom } from "../utils/text.ts";

/** How a profile finds context files (AGENTS.md, CLAUDE.md, GEMINI.md, ...). */
export interface ContextFilePolicy {
	/** File names, or paths relative to a directory, checked in each directory in priority order. */
	files: string[];
	/** "first" loads the first existing file per directory; "all" loads every existing one. */
	mode: "first" | "all";
	/** Directories searched for global context files besides the profile directory, as absolute paths. */
	globalDirs: string[];
	/** Whether `@path` imports inside context files are loaded too (Claude Code style). */
	imports: boolean;
}

/** profile.json as written by users and templates; every field is optional. */
export interface ProfileManifest {
	description?: string;
	contextFiles?: string[];
	contextFileMode?: "first" | "all";
	globalContextDirs?: string[];
	contextImports?: boolean;
	/** Environment variables set at startup unless the user already set them. */
	env?: Record<string, string>;
	/** Foreign-harness compatibility settings, read by the compat extension. */
	compat?: Record<string, unknown>;
	/** Permission rules in Claude Code's format (allow, ask, deny, defaultMode). */
	permissions?: Record<string, unknown>;
	/** Hooks in Claude Code's format, keyed by event name. */
	hooks?: Record<string, unknown>;
	/** Which agents the subagent tool offers: `profiles`, `external` harness CLIs and `custom` commands. */
	subagents?: Record<string, unknown>;
}

export const PROFILE_MANIFEST_FILE = "profile.json";

/** pi's own context file names, used when a profile does not name any. */
export const DEFAULT_CONTEXT_FILES = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];

/** Read the manifest of the profile in agentDir; a missing file is an empty manifest, invalid fields warn and are dropped. */
export function readProfileManifest(agentDir: string): ProfileManifest {
	const path = join(agentDir, PROFILE_MANIFEST_FILE);
	let raw: unknown;
	try {
		raw = JSON.parse(stripBom(readFileSync(path, "utf-8")));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			console.error(chalk.yellow(`Warning: Could not read ${path}: ${error}`));
		}
		return {};
	}
	if (!isRecord(raw)) {
		console.error(chalk.yellow(`Warning: ${path} must contain a JSON object.`));
		return {};
	}
	return parseManifest(raw, path);
}

// profile.json is user-edited input: keep fields with the right type, warn about the rest.
function parseManifest(raw: Record<string, unknown>, path: string): ProfileManifest {
	const manifest: ProfileManifest = {};
	const invalid: string[] = [];
	for (const [key, value] of Object.entries(raw)) {
		switch (key) {
			case "description":
				if (typeof value === "string") manifest.description = value;
				else invalid.push(key);
				break;
			case "contextFiles":
			case "globalContextDirs":
				if (isStringArray(value)) manifest[key] = value;
				else invalid.push(key);
				break;
			case "contextFileMode":
				if (value === "first" || value === "all") manifest.contextFileMode = value;
				else invalid.push(key);
				break;
			case "contextImports":
				if (typeof value === "boolean") manifest.contextImports = value;
				else invalid.push(key);
				break;
			case "env":
				if (isRecord(value) && Object.values(value).every((entry) => typeof entry === "string")) {
					manifest.env = value as Record<string, string>;
				} else invalid.push(key);
				break;
			case "compat":
			case "permissions":
			case "hooks":
			case "subagents":
				if (isRecord(value)) manifest[key] = value;
				else invalid.push(key);
				break;
			default:
				// Unknown keys are left for newer versions and other tools ($schema, comments).
				break;
		}
	}
	if (invalid.length > 0) {
		console.error(chalk.yellow(`Warning: Ignoring invalid ${invalid.join(", ")} in ${path}`));
	}
	return manifest;
}

/** The context-file policy of the profile in agentDir; directories resolve relative to it. */
export function getContextFilePolicy(agentDir: string): ContextFilePolicy {
	const manifest = readProfileManifest(agentDir);
	return {
		files: manifest.contextFiles?.length ? manifest.contextFiles : DEFAULT_CONTEXT_FILES,
		mode: manifest.contextFileMode ?? "first",
		globalDirs: (manifest.globalContextDirs ?? []).map((dir) => resolvePath(dir, agentDir)),
		imports: manifest.contextImports ?? false,
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}
