// Experimental features: the registry /experiments and the Experiments settings tab list, and their state
// in the `experiments` setting.
import type { Settings } from "../core/settings-manager.ts";

/** One experimental feature the user can switch on or off. */
export interface Experiment {
	id: string;
	label: string;
	description: string;
	enabledByDefault: boolean;
}

/**
 * Every experimental feature. A feature reads its state with `isExperimentEnabled`; extensions pass
 * `pi.getSettings()`, which reflects a toggle at once.
 */
export const EXPERIMENTS: readonly Experiment[] = [];

/** Whether an experimental feature is on: the user's choice, else the feature's default. */
export function isExperimentEnabled(settings: Pick<Settings, "experiments">, id: string): boolean {
	const choice = settings.experiments?.[id];
	if (choice !== undefined) return choice;
	return EXPERIMENTS.find((experiment) => experiment.id === id)?.enabledByDefault ?? false;
}
