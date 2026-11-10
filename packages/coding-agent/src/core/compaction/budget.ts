// Compaction budgets that fit the context window: the reserve and the kept tail scaled to small windows.
import type { CompactionSettings } from "./compaction.ts";

/** The compaction budgets measured in tokens. */
export type CompactionBudget = "reserveTokens" | "keepRecentTokens";

// At most this share of the window goes to the reserve plus the kept tail. The rest holds the system
// prompt, the summary, and the error of the character-based estimate, which runs low for other
// tokenizers (Qwen) and non-English text.
const MAX_COMPACTION_BUDGET_SHARE = 0.5;

/** Whether the reserve plus the kept tail leave room for the system prompt and summary in `contextWindow`. */
export function compactionSettingsFit(settings: CompactionSettings, contextWindow: number): boolean {
	return (
		contextWindow <= 0 ||
		settings.reserveTokens + settings.keepRecentTokens <= contextWindow * MAX_COMPACTION_BUDGET_SHARE
	);
}

/**
 * Scale the budgets not in `chosen` down until both fit `contextWindow`. Defaults sized for 200k windows
 * otherwise keep more after compaction than the threshold allows on a 32k local model, and every turn
 * compacts again. Budgets the user chose stay. Returns `settings` itself when nothing changes.
 */
export function fitCompactionSettings(
	settings: CompactionSettings,
	contextWindow: number,
	chosen: ReadonlySet<CompactionBudget>,
): CompactionSettings {
	if (compactionSettingsFit(settings, contextWindow)) return settings;
	const scaled = (["reserveTokens", "keepRecentTokens"] as const).filter((budget) => !chosen.has(budget));
	if (scaled.length === 0) return settings;
	const fixedTokens =
		settings.reserveTokens + settings.keepRecentTokens - scaled.reduce((sum, b) => sum + settings[b], 0);
	const room = Math.max(0, contextWindow * MAX_COMPACTION_BUDGET_SHARE - fixedTokens);
	const scale = room / scaled.reduce((sum, budget) => sum + settings[budget], 0);
	const fitted = { ...settings };
	for (const budget of scaled) fitted[budget] = Math.floor(settings[budget] * scale);
	return fitted;
}
