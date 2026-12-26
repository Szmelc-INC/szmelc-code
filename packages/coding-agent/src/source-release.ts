// Installs szmelc-code releases from the source checkout's git tags and switches the version the system runs.
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import chalk from "chalk";
import lockfile from "proper-lockfile";
import { APP_NAME, getConfigHome, getPackageDir } from "./config.ts";
import { spawnProcess, spawnProcessSync, waitForChildProcess } from "./utils/child-process.ts";
import { comparePackageVersions } from "./utils/version-check.ts";

export interface SourceReleaseUpdateOptions {
	/** Version to install and activate; the newest tagged release when omitted. */
	to?: string;
	/** Reinstall the target release even when it is already installed and active. */
	force: boolean;
}

// Namespaced so upstream pi's plain vX.Y.Z tags, fetched into the same repository, never count as szmelc-code releases.
const RELEASE_TAG_PREFIX = `${APP_NAME}-v`;
const RELEASE_VERSION_RE = /^\d+\.\d+\.\d+$/;
const LAUNCHER_ENV = "SZMELC_LAUNCHER";

/** Directory holding installed releases, the active version file and the launcher shim. */
export function getSourceReleaseRoot(): string {
	return join(getConfigHome(), "install");
}

/** Install the requested (or newest) tagged release and make it the version the system launcher runs. */
export async function runSourceReleaseUpdate(options: SourceReleaseUpdateOptions): Promise<void> {
	const repoRoot = getSourceRepoRoot();
	fetchReleaseTags(repoRoot);
	const versions = listReleaseVersions(repoRoot);
	if (versions.length === 0) {
		throw new Error(`No ${RELEASE_TAG_PREFIX}* tags found in ${repoRoot}.`);
	}
	const target = options.to ? options.to.replace(/^v/, "") : versions[versions.length - 1];
	if (!versions.includes(target)) {
		throw new Error(`${APP_NAME} ${target} is not a tagged release. Available: ${versions.join(", ")}`);
	}

	const root = getSourceReleaseRoot();
	const active = readActiveVersion(root);
	if (target === active && !options.force) {
		linkLauncher(root);
		console.log(chalk.green(`${APP_NAME} is already at ${target}. Use --force to reinstall it.`));
		return;
	}

	mkdirSync(join(root, "releases"), { recursive: true });
	let releaseLock: () => Promise<void>;
	try {
		releaseLock = await lockfile.lock(join(root, "update"), { realpath: false });
	} catch (error: unknown) {
		if (error instanceof Error && "code" in error && error.code === "ELOCKED") {
			throw new Error(`Another ${APP_NAME} update is already running.`);
		}
		throw error;
	}
	try {
		await installRelease(repoRoot, root, target, options.force);
		writeActiveVersion(root, target);
		writeShim(root);
	} finally {
		await releaseLock();
	}
	linkLauncher(root);

	if (!active || active === target) {
		console.log(chalk.green(`Installed ${APP_NAME} ${target}`));
		return;
	}
	const direction = (comparePackageVersions(target, active) ?? 0) < 0 ? "Downgraded" : "Upgraded";
	console.log(chalk.green(`${direction} ${APP_NAME} from ${active} to ${target}`));
}

// The repository's main checkout, not the release worktree running this update, which a reinstall moves away.
function getSourceRepoRoot(): string {
	const result = git(getPackageDir(), ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
	if (result.status !== 0) {
		throw new Error(`${APP_NAME} can only update from a git source checkout; ${getPackageDir()} is not one.`);
	}
	return dirname(result.stdout.trim());
}

// Offline use must still be able to switch between tags already present locally.
function fetchReleaseTags(repoRoot: string): void {
	const result = git(repoRoot, [
		"fetch",
		"--quiet",
		"origin",
		`refs/tags/${RELEASE_TAG_PREFIX}*:refs/tags/${RELEASE_TAG_PREFIX}*`,
	]);
	if (result.status !== 0) {
		console.error(
			chalk.yellow(`Could not fetch release tags from origin; using local tags. ${result.stderr.trim()}`),
		);
	}
}

function listReleaseVersions(repoRoot: string): string[] {
	const result = git(repoRoot, ["tag", "--list", `${RELEASE_TAG_PREFIX}*`]);
	return result.stdout
		.split("\n")
		.map((tag) => tag.trim().slice(RELEASE_TAG_PREFIX.length))
		.filter((version) => RELEASE_VERSION_RE.test(version))
		.sort((left, right) => comparePackageVersions(left, right) ?? 0);
}

function readActiveVersion(root: string): string | undefined {
	try {
		return readFileSync(join(root, "current-version"), "utf8").trim() || undefined;
	} catch {
		return undefined;
	}
}

async function installRelease(repoRoot: string, root: string, version: string, force: boolean): Promise<void> {
	const releaseDir = join(root, "releases", version);
	if (existsSync(releaseDir) && !force) {
		verifyRelease(releaseDir, version);
		return;
	}

	// Build beside the installed copy so a failed reinstall (offline hydrate, npm error) leaves it running.
	const stageDir = join(root, "releases", `.staging-${version}-${process.pid}`);
	console.log(chalk.dim(`Installing ${APP_NAME} ${version} into ${releaseDir}...`));
	const added = git(repoRoot, ["worktree", "add", "--detach", stageDir, `${RELEASE_TAG_PREFIX}${version}`]);
	if (added.status !== 0) {
		throw new Error(`git worktree add failed: ${added.stderr.trim()}`);
	}
	try {
		await runNpm(stageDir, ["ci", "--ignore-scripts", "--no-fund", "--no-audit", "--loglevel=error"]);
		await runNpm(stageDir, ["run", "--silent", "hydrate:model-data"]);
		verifyRelease(stageDir, version);
	} catch (error: unknown) {
		removeRelease(repoRoot, stageDir);
		throw error;
	}
	// Set the old copy aside instead of deleting it first, so a failed move can put it back.
	const retiredDir = existsSync(releaseDir) ? `${stageDir}-retired` : undefined;
	if (retiredDir) moveRelease(repoRoot, releaseDir, retiredDir);
	try {
		moveRelease(repoRoot, stageDir, releaseDir);
	} catch (error: unknown) {
		if (retiredDir) moveRelease(repoRoot, retiredDir, releaseDir);
		removeRelease(repoRoot, stageDir);
		throw error;
	}
	if (retiredDir) removeRelease(repoRoot, retiredDir);
}

function moveRelease(repoRoot: string, from: string, to: string): void {
	const moved = git(repoRoot, ["worktree", "move", from, to]);
	if (moved.status !== 0) {
		throw new Error(`git worktree move failed: ${moved.stderr.trim()}`);
	}
}

function removeRelease(repoRoot: string, releaseDir: string): void {
	git(repoRoot, ["worktree", "remove", "--force", releaseDir]);
	rmSync(releaseDir, { recursive: true, force: true });
	git(repoRoot, ["worktree", "prune"]);
}

async function runNpm(cwd: string, args: string[]): Promise<void> {
	const code = await waitForChildProcess(spawnProcess("npm", args, { cwd, stdio: "inherit" }));
	if (code !== 0) throw new Error(`npm ${args.join(" ")} exited with code ${code ?? "unknown"}`);
}

function verifyRelease(releaseDir: string, version: string): void {
	const result = spawnProcessSync(join(releaseDir, "bin", APP_NAME), ["--version"], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	});
	const reported = result.stdout?.trim();
	if (result.status !== 0 || reported !== version) {
		const reason = result.error?.message || result.stderr?.trim() || `reported ${reported || "no version"}`;
		throw new Error(`Could not verify ${APP_NAME} ${version} in ${releaseDir}: ${reason}`);
	}
}

function writeActiveVersion(root: string, version: string): void {
	const currentPath = join(root, "current-version");
	const temporaryPath = `${currentPath}.tmp.${process.pid}`;
	writeFileSync(temporaryPath, `${version}\n`);
	renameSync(temporaryPath, currentPath);
}

function writeShim(root: string): void {
	const shimPath = getShimPath(root);
	mkdirSync(dirname(shimPath), { recursive: true });
	writeFileSync(
		shimPath,
		`#!/usr/bin/env bash
# Runs the active ${APP_NAME} release from ${root}. Written by \`${APP_NAME} update\`.
set -euo pipefail
ROOT="$(cd "$(dirname "$(readlink -f "\${BASH_SOURCE[0]}")")/.." && pwd)"
export ${LAUNCHER_ENV}="\${${LAUNCHER_ENV}:-\${BASH_SOURCE[0]}}"
RELEASE="$(cat "$ROOT/current-version")"
# An older release may predate \`update --to\`, so updates always run through the newest installed one.
if [ "\${1:-}" = "update" ]; then
	RELEASE="$(ls "$ROOT/releases" | grep -E '^[0-9]+\\.[0-9]+\\.[0-9]+$' | sort -V | tail -n 1)"
fi
exec "$ROOT/releases/$RELEASE/bin/${APP_NAME}" "$@"
`,
	);
	chmodSync(shimPath, 0o755);
}

function getShimPath(root: string): string {
	return join(root, "bin", APP_NAME);
}

// Repoint the symlink the user started szmelc-code through (e.g. ~/.local/bin/szmelc-code) at the shim, once.
function linkLauncher(root: string): void {
	const shimPath = getShimPath(root);
	if (!existsSync(shimPath)) return;
	const launcher = process.env[LAUNCHER_ENV];
	const stat = launcher ? lstatSync(launcher, { throwIfNoEntry: false }) : undefined;
	const previous = launcher && stat ? realpathSync(launcher) : undefined;
	if (previous === realpathSync(shimPath)) return;
	if (!launcher || !previous || !stat?.isSymbolicLink()) {
		console.log(chalk.yellow(`Put the release launcher on PATH: ln -sf ${shimPath} ~/.local/bin/${APP_NAME}`));
		return;
	}
	const temporaryPath = `${launcher}.tmp.${process.pid}`;
	symlinkSync(shimPath, temporaryPath);
	renameSync(temporaryPath, launcher);
	console.log(
		chalk.dim(`${launcher} now runs ${shimPath} (was ${previous}; restore: ln -sf ${previous} ${launcher})`),
	);
}

function git(cwd: string, args: string[]) {
	return spawnProcessSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}
