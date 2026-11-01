/**
 * `/profile`: show and switch profiles inside a session. The CLI loads it as a built-in extension.
 *
 * Every path a session uses (settings, models, credentials, sessions, extensions) belongs to the
 * profile chosen at startup, so switching ends this process and starts `--profile <name>` in its place.
 */

import { APP_NAME, ENV_AGENT_DIR, getActiveProfile } from "../../config.ts";
import type { ExtensionCommandContext, ExtensionFactory } from "../../core/extensions/types.ts";
import { relaunchWithProfileOnExit } from "../../szmelc/profile-relaunch.ts";
import { isKnownProfile, listProfiles, listProfileTemplates, saveActiveProfile } from "../../szmelc/profiles.ts";

interface ProfileChoice {
	name: string;
	label: string;
}

export function createProfilesExtension(): ExtensionFactory {
	return (pi) => {
		pi.registerCommand("profile", {
			description: "Show or switch the profile: /profile [name], /profile use <name> also saves it as default",
			getArgumentCompletions: (prefix) =>
				listProfileChoices()
					.filter((choice) => choice.name.startsWith(prefix.trim()))
					.map((choice) => ({ value: choice.name, label: choice.name, description: choice.label })),
			handler: async (args, ctx) => {
				const [first, second] = args.trim().split(/\s+/).filter(Boolean);
				const saveAsDefault = first === "use";
				const requested = saveAsDefault ? second : first;
				await switchProfile(requested, saveAsDefault, ctx);
			},
		});

		pi.on("session_start", (_event, ctx) => {
			ctx.ui.setStatus(
				"profile",
				`profile: ${process.env[ENV_AGENT_DIR] ? ENV_AGENT_DIR : getActiveProfile().name}`,
			);
		});
	};
}

async function switchProfile(
	requested: string | undefined,
	saveAsDefault: boolean,
	ctx: ExtensionCommandContext,
): Promise<void> {
	if (process.env[ENV_AGENT_DIR]) {
		ctx.ui.notify(`${ENV_AGENT_DIR} is set, so profiles are bypassed. Unset it to switch profiles.`, "error");
		return;
	}
	const current = getActiveProfile().name;
	const name = requested ?? (await pickProfile(current, ctx));
	if (name === undefined) {
		return;
	}
	if (!isKnownProfile(name)) {
		ctx.ui.notify(`Unknown profile "${name}". Create it with: ${APP_NAME} profile new ${name}`, "error");
		return;
	}
	if (saveAsDefault) {
		saveActiveProfile(name);
	}
	if (name === current) {
		ctx.ui.notify(saveAsDefault ? `Default profile: ${name}` : `Already using profile ${name}`, "info");
		return;
	}
	if (!ctx.hasUI) {
		ctx.ui.notify(`Restart with "${APP_NAME} --profile ${name}" to switch profiles.`, "info");
		return;
	}
	relaunchWithProfileOnExit(name);
	ctx.shutdown();
}

async function pickProfile(current: string, ctx: ExtensionCommandContext): Promise<string | undefined> {
	const choices = listProfileChoices();
	const labels = choices.map((choice) => `${choice.name === current ? "* " : "  "}${choice.name}  ${choice.label}`);
	const picked = await ctx.ui.select(`Profile (current: ${current})`, labels);
	return picked === undefined ? undefined : choices[labels.indexOf(picked)]?.name;
}

/** Existing profiles first, then templates that are created on first use. */
function listProfileChoices(): ProfileChoice[] {
	const profiles = listProfiles();
	const existing = new Set(profiles.map((profile) => profile.name));
	return [
		...profiles.map((profile) => ({ name: profile.name, label: profile.description ?? "" })),
		...listProfileTemplates()
			.filter((template) => !existing.has(template.name))
			.map((template) => ({ name: template.name, label: `${template.description ?? ""} (new)`.trim() })),
	];
}

export default createProfilesExtension();
