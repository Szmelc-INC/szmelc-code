// `szmelc-code profile ...`: list, inspect, create, select and delete profiles without starting a session.
import { existsSync } from "node:fs";
import chalk from "chalk";
import {
	APP_NAME,
	ENV_AGENT_DIR,
	ENV_PROFILE,
	getActiveProfile,
	getProfileDir,
	getProfilesDir,
	isValidProfileName,
	type ProfileSource,
} from "../config.ts";
import { getContextFilePolicy, readProfileManifest } from "./profile-manifest.ts";
import {
	createProfile,
	findProfileTemplate,
	installIdentity,
	isKnownProfile,
	listProfiles,
	listProfileTemplates,
	removeProfile,
	saveActiveProfile,
	UnknownProfileError,
} from "./profiles.ts";

const HELP = `${chalk.bold("Usage:")}
  ${APP_NAME} profile [list]                     List profiles and templates
  ${APP_NAME} profile show [name]                Show a profile's directory and context-file policy
  ${APP_NAME} profile use <name>                 Make <name> the default profile
  ${APP_NAME} profile new <name> [--from <src>]  Create a profile from a template or another profile
  ${APP_NAME} profile rm <name> --yes            Delete a profile, including its sessions
  ${APP_NAME} profile path [name]                Print a profile's directory
  ${APP_NAME} profile identity [name] [--force]  Bring the Szmelc identity (SOUL.md, MORALITY.md, ...) into a profile
  ${APP_NAME} --profile <name> ...               Run once with another profile (short: -P)

Every profile is a complete, independent agent directory: settings, models, credentials,
MCP servers, sessions, extensions, skills, prompts, themes and context files.
In a session, /profile switches profiles.`;

const HELP_HINT = chalk.dim(`Use "${APP_NAME} profile --help" for usage.`);

const SOURCE_LABELS: Record<ProfileSource, string> = {
	env: `--profile or ${ENV_PROFILE}`,
	active: `saved with "${APP_NAME} profile use"`,
	default: "default",
};

/** Run a profile subcommand; returns the process exit code. */
export function runProfileCommand(args: string[]): number {
	const [command = "list", ...rest] = args;
	try {
		switch (command) {
			case "list":
				return listCommand();
			case "show":
				return showCommand(rest[0]);
			case "use":
				return useCommand(requireName(rest[0], "use"));
			case "new":
				return newCommand(rest);
			case "rm":
			case "remove":
				return removeCommand(requireName(rest[0], "rm"), rest.includes("--yes") || rest.includes("-y"));
			case "path":
				console.log(rest[0] ? getProfileDir(requireName(rest[0], "path")) : getActiveProfile().dir);
				return 0;
			case "identity":
				return identityCommand(rest[0], rest.includes("--force"));
			case "--help":
			case "-h":
			case "help":
				console.log(HELP);
				return 0;
			default:
				console.error(chalk.red(`Unknown profile command "${command}".`));
				console.error(HELP_HINT);
				return 1;
		}
	} catch (error) {
		console.error(chalk.red(`Error: ${error instanceof Error ? error.message : String(error)}`));
		return 1;
	}
}

function requireName(name: string | undefined, command: string): string {
	if (name === undefined || name.startsWith("-")) {
		throw new Error(`"${APP_NAME} profile ${command}" needs a profile name.`);
	}
	if (!isValidProfileName(name)) {
		throw new Error(`Invalid profile name "${name}": use letters, digits, ".", "_" and "-".`);
	}
	return name;
}

function listCommand(): number {
	const active = getActiveProfile();
	const profiles = listProfiles();
	const existing = new Set(profiles.map((profile) => profile.name));
	const templates = listProfileTemplates().filter((template) => !existing.has(template.name));
	const width = Math.max(8, ...[...profiles, ...templates].map((entry) => entry.name.length));

	console.log(chalk.bold(`Profiles (${getProfilesDir()}):`));
	if (profiles.length === 0) {
		console.log(chalk.dim("  none yet"));
	}
	for (const profile of profiles) {
		const marker = profile.name === active.name ? chalk.green("*") : " ";
		console.log(`${marker} ${profile.name.padEnd(width)}  ${chalk.dim(profile.description ?? "")}`);
	}
	if (templates.length > 0) {
		console.log();
		console.log(chalk.bold("Templates (created on first use):"));
		for (const template of templates) {
			const marker = template.name === active.name ? chalk.green("*") : " ";
			console.log(`${marker} ${template.name.padEnd(width)}  ${chalk.dim(template.description ?? "")}`);
		}
	}
	console.log();
	console.log(chalk.dim(`* active: ${active.name} (${SOURCE_LABELS[active.source]})`));
	if (process.env[ENV_AGENT_DIR]) {
		console.log(chalk.yellow(`${ENV_AGENT_DIR} is set, so profiles are bypassed: ${process.env[ENV_AGENT_DIR]}`));
	}
	return 0;
}

function showCommand(requested: string | undefined): number {
	const active = getActiveProfile();
	const name = requested === undefined ? active.name : requireName(requested, "show");
	const dir = getProfileDir(name);
	const created = existsSync(dir);
	// A profile not created yet is described by its template.
	const sourceDir = created ? dir : findProfileTemplate(name);
	if (sourceDir === undefined) {
		throw new UnknownProfileError(name);
	}
	const manifest = readProfileManifest(sourceDir);
	const policy = getContextFilePolicy(sourceDir);

	console.log(`${chalk.bold("Profile:")} ${name}${name === active.name ? chalk.green(" (active)") : ""}`);
	if (name === active.name) {
		console.log(`${chalk.bold("Selected by:")} ${SOURCE_LABELS[active.source]}`);
	}
	console.log(`${chalk.bold("Directory:")} ${dir}${created ? "" : chalk.dim(" (created on first use)")}`);
	if (manifest.description) {
		console.log(`${chalk.bold("Description:")} ${manifest.description}`);
	}
	console.log(
		`${chalk.bold("Context files:")} ${policy.files.join(", ")} ${chalk.dim(`(${policy.mode} per directory)`)}`,
	);
	if (policy.globalDirs.length > 0) {
		console.log(`${chalk.bold("Global context dirs:")} ${policy.globalDirs.join(", ")}`);
	}
	console.log(`${chalk.bold("@imports:")} ${policy.imports ? "on" : "off"}`);
	const envKeys = Object.keys(manifest.env ?? {});
	if (envKeys.length > 0) {
		console.log(`${chalk.bold("Environment:")} ${envKeys.join(", ")}`);
	}
	if (manifest.compat) {
		console.log(`${chalk.bold("Compat:")} ${Object.keys(manifest.compat).join(", ")}`);
	}
	return 0;
}

function useCommand(name: string): number {
	if (!isKnownProfile(name)) {
		throw new UnknownProfileError(name);
	}
	saveActiveProfile(name);
	console.log(chalk.green(`Default profile: ${name}`));
	console.log(chalk.dim(`New ${APP_NAME} processes start with it unless --profile selects another.`));
	return 0;
}

function newCommand(args: string[]): number {
	const name = requireName(args[0], "new");
	const fromIndex = args.indexOf("--from");
	const from = fromIndex === -1 ? undefined : requireName(args[fromIndex + 1], "new --from");
	const dir = createProfile(name, from);
	console.log(chalk.green(`Created profile ${name}: ${dir}`));
	console.log(
		chalk.dim(`Run it with "${APP_NAME} -P ${name}" or make it the default with "${APP_NAME} profile use ${name}".`),
	);
	return 0;
}

function removeCommand(name: string, confirmed: boolean): number {
	if (!confirmed) {
		console.error(chalk.yellow(`This deletes ${getProfileDir(name)}, including its sessions and credentials.`));
		console.error(chalk.dim(`Run "${APP_NAME} profile rm ${name} --yes" to confirm.`));
		return 1;
	}
	removeProfile(name);
	console.log(chalk.green(`Deleted profile ${name}`));
	return 0;
}

function identityCommand(name: string | undefined, force: boolean): number {
	const profile =
		name === undefined || name.startsWith("-")
			? getActiveProfile()
			: { name: requireName(name, "identity"), dir: getProfileDir(name), source: "env" as const };
	const { written, kept } = installIdentity(profile, force);
	console.log(chalk.green(`The Szmelc identity is in ${profile.name}: ${profile.dir}`));
	for (const file of written) console.log(`  wrote  ${file}`);
	for (const file of kept) console.log(chalk.dim(`  kept   ${file}   (there already; --force overwrites)`));
	if (kept.includes("AGENTS.md")) {
		console.log(
			chalk.dim(
				`SOUL.md and MORALITY.md load in every session; the rest of the pack is beside your own files (skill: szmelc-identity).`,
			),
		);
	}
	return 0;
}
