// The profile store: bundled templates, creating, copying, listing, removing and selecting profiles.
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import {
	type ActiveProfile,
	APP_NAME,
	DEFAULT_PROFILE_NAME,
	ENV_AGENT_DIR,
	ENV_PROFILE,
	ENV_PROFILE_ENV_KEYS,
	getActiveProfile,
	getActiveProfileFilePath,
	getAgentDir,
	getProfileDir,
	getProfilesDir,
	getProfileTemplatesDir,
	isValidProfileName,
	readActiveProfileName,
} from "../config.ts";
import { DEFAULT_CONTEXT_FILES, PROFILE_MANIFEST_FILE, readProfileManifest } from "./profile-manifest.ts";

/** The identity pack: who a Szmelc agent is, one document per file (kept in step with WRAPI's soul pack). */
export const IDENTITY_FILES = [
	"SOUL.md",
	"MORALITY.md",
	"HIVE.md",
	"LEVELS.md",
	"SZMELC.md",
	"ATOMIC.md",
	"AGENTS.md",
	"MEMORY.md",
	"USER.md",
];

/** The documents of the pack every session loads; the rest is read when a task needs them. */
export const IDENTITY_CONTEXT_FILES = ["SOUL.md", "MORALITY.md"];

/**
 * Bring the identity pack into a profile that predates it: the files are copied from the
 * default template (a file that is there stays, unless force), and the manifest learns to
 * load every context file, the identity among them.
 */
export function installIdentity(profile: ActiveProfile, force = false): { written: string[]; kept: string[] } {
	const template = findProfileTemplate(DEFAULT_PROFILE_NAME);
	if (!template) {
		throw new Error("The default profile template is missing.");
	}
	ensureProfileDir(profile);
	const written: string[] = [];
	const kept: string[] = [];
	for (const file of IDENTITY_FILES) {
		const target = join(profile.dir, file);
		if (existsSync(target) && !force) {
			kept.push(file);
			continue;
		}
		copyFileSync(join(template, file), target);
		written.push(file);
	}
	const path = join(profile.dir, PROFILE_MANIFEST_FILE);
	let raw: Record<string, unknown> = {};
	if (existsSync(path)) {
		raw = JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>;
	}
	const files = Array.isArray(raw.contextFiles)
		? raw.contextFiles.filter((file): file is string => typeof file === "string")
		: [...DEFAULT_CONTEXT_FILES];
	for (const file of IDENTITY_CONTEXT_FILES) {
		if (!files.includes(file)) {
			files.push(file);
		}
	}
	raw.contextFiles = files;
	raw.contextFileMode ??= "all";
	writeFileSync(path, `${JSON.stringify(raw, null, "\t")}\n`);
	return { written, kept };
}

/** A profile directory or bundled template. */
export interface ProfileEntry {
	name: string;
	dir: string;
	description?: string;
}

/** Profiles that exist under the profiles directory, sorted by name. */
export function listProfiles(): ProfileEntry[] {
	return listProfileEntries(getProfilesDir());
}

/** Bundled templates that new profiles start from, sorted by name. */
export function listProfileTemplates(): ProfileEntry[] {
	return listProfileEntries(getProfileTemplatesDir()).filter((entry) =>
		existsSync(join(entry.dir, PROFILE_MANIFEST_FILE)),
	);
}

function listProfileEntries(root: string): ProfileEntry[] {
	let names: string[];
	try {
		names = readdirSync(root, { withFileTypes: true })
			.filter((entry) => entry.isDirectory() && isValidProfileName(entry.name))
			.map((entry) => entry.name);
	} catch {
		return [];
	}
	return names.sort().map((name) => {
		const dir = join(root, name);
		return { name, dir, description: readProfileManifest(dir).description };
	});
}

/** The bundled template directory with this name, if there is one. */
export function findProfileTemplate(name: string): string | undefined {
	const dir = join(getProfileTemplatesDir(), name);
	return isValidProfileName(name) && existsSync(join(dir, PROFILE_MANIFEST_FILE)) ? dir : undefined;
}

/** Whether a profile exists, or is created on first use from the template of the same name. */
export function isKnownProfile(name: string): boolean {
	return isValidProfileName(name) && (existsSync(getProfileDir(name)) || findProfileTemplate(name) !== undefined);
}

/** Thrown when a profile neither exists nor has a template to start from. */
export class UnknownProfileError extends Error {
	constructor(name: string) {
		super(`Unknown profile "${name}". Create it with: ${APP_NAME} profile new ${name}`);
		this.name = "UnknownProfileError";
	}
}

/** Prepare the profile this process runs with: create its directory on first use, then apply its `env`. */
export function activateProfile(): void {
	// An explicit agent directory bypasses profiles; its profile.json still applies.
	if (!process.env[ENV_AGENT_DIR]) {
		ensureProfileDir(getActiveProfile());
	}
	applyProfileEnv(getAgentDir());
}

/** Create the active profile's directory on first use, from the template of the same name. */
export function ensureProfileDir(profile: ActiveProfile): void {
	if (existsSync(profile.dir)) return;
	const template = findProfileTemplate(profile.name);
	if (template) {
		cpSync(template, profile.dir, { recursive: true });
	} else if (profile.name === DEFAULT_PROFILE_NAME) {
		mkdirSync(profile.dir, { recursive: true });
	} else {
		throw new UnknownProfileError(profile.name);
	}
}

/**
 * Create a profile. `from` names an existing profile to copy (its sessions stay behind) or a template;
 * without it, the template of the same name is used, or the default template.
 */
export function createProfile(name: string, from: string | undefined): string {
	if (!isValidProfileName(name)) {
		throw new Error(`Invalid profile name "${name}": use letters, digits, ".", "_" and "-".`);
	}
	const dir = getProfileDir(name);
	if (existsSync(dir)) {
		throw new Error(`Profile "${name}" already exists: ${dir}`);
	}
	const sourceProfileDir = from !== undefined && isValidProfileName(from) ? getProfileDir(from) : undefined;
	if (sourceProfileDir && existsSync(sourceProfileDir)) {
		cpSync(sourceProfileDir, dir, {
			recursive: true,
			filter: (path) => relative(sourceProfileDir, path).split(/[\\/]/)[0] !== "sessions",
		});
		return dir;
	}
	const templateName = from ?? (findProfileTemplate(name) ? name : DEFAULT_PROFILE_NAME);
	const template = findProfileTemplate(templateName);
	if (!template) {
		throw new Error(`No profile or template named "${templateName}".`);
	}
	cpSync(template, dir, { recursive: true });
	return dir;
}

/** Delete a profile directory, including its sessions, and forget it as the saved active profile. */
export function removeProfile(name: string): void {
	if (!isValidProfileName(name) || !existsSync(getProfileDir(name))) {
		throw new UnknownProfileError(name);
	}
	rmSync(getProfileDir(name), { recursive: true, force: true });
	if (readActiveProfileName() === name) {
		rmSync(getActiveProfileFilePath(), { force: true });
	}
}

/** Save the profile new processes use when neither --profile nor the profile variable selects one. */
export function saveActiveProfile(name: string): void {
	const path = getActiveProfileFilePath();
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${name}\n`);
}

/**
 * Remove `--profile <name>`, `--profile=<name>` and `-P <name>` (before `--`) from the arguments and
 * select the named profile through the profile environment variable, which child processes inherit.
 */
export function applyProfileFlag(args: string[]): string[] {
	const rest: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--") {
			rest.push(...args.slice(i));
			break;
		}
		if (arg === "--profile" || arg === "-P") {
			const name = args[i + 1];
			if (name === undefined || name.startsWith("-")) {
				throw new Error(`${arg} requires a profile name.`);
			}
			process.env[ENV_PROFILE] = name;
			i++;
		} else if (arg.startsWith("--profile=")) {
			process.env[ENV_PROFILE] = arg.slice("--profile=".length);
		} else {
			rest.push(arg);
		}
	}
	return rest;
}

/**
 * Set the variables from the profile's `env` that the user has not set. Variables that a parent
 * process's profile set are dropped first, so a child running another profile does not inherit them.
 */
export function applyProfileEnv(agentDir: string): void {
	for (const key of (process.env[ENV_PROFILE_ENV_KEYS] ?? "").split(",")) {
		if (key) delete process.env[key];
	}
	const applied: string[] = [];
	for (const [key, value] of Object.entries(readProfileManifest(agentDir).env ?? {})) {
		if (process.env[key] === undefined) {
			process.env[key] = value;
			applied.push(key);
		}
	}
	if (applied.length > 0) {
		process.env[ENV_PROFILE_ENV_KEYS] = applied.join(",");
	} else {
		delete process.env[ENV_PROFILE_ENV_KEYS];
	}
}
