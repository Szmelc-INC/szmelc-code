/**
 * Endless context for long runs on small local windows, behind the `context-ledger` experiment:
 * compaction rebuilds context from a work ledger without calling a model, old tool output is replaced
 * with stubs, and a run stops after compactions that made no progress. The CLI loads it as a built-in
 * extension. The notice about compaction budgets scaled to, or not fitting, the window is always on.
 */

import type { Model } from "@earendil-works/pi-ai";
import { compactionSettingsFit } from "../../core/compaction/index.ts";
import type { ExtensionContext, ExtensionFactory } from "../../core/extensions/types.ts";
import { SettingsManager } from "../../core/settings-manager.ts";
import { isExperimentEnabled } from "../../szmelc/experiments.ts";
import { planEvictions } from "./eviction.ts";
import { foldLedger, isLedger, renderLedger } from "./ledger.ts";

/** The experiment that switches the ledger, eviction, and the progress guard on. */
export const CONTEXT_LEDGER_EXPERIMENT = "context-ledger";

/** Ledger compactions in a row without a changed file, a passing check, a commit, or a user message. */
export const IDLE_COMPACTION_LIMIT = 3;

/** The extension: ledger compaction, tool output eviction, the progress guard, and the budget notice. */
export function createContextLedgerExtension(): ExtensionFactory {
	return (pi) => {
		const enabled = (): boolean => isExperimentEnabled(pi.getSettings(), CONTEXT_LEDGER_EXPERIMENT);
		const warned = new Set<string>();
		// pi.getSettings() works only once a session runs.
		let sessionStarted = false;

		const reportBudget = (model: Model<any> | undefined, ctx: ExtensionContext): void => {
			const key = model ? `${model.provider}/${model.id}@${model.contextWindow}` : "";
			if (!model || !sessionStarted || warned.has(key)) return;
			const settingsManager = SettingsManager.inMemory(pi.getSettings());
			const configured = settingsManager.getCompactionSettings({ provider: model.provider, id: model.id });
			const used = settingsManager.getCompactionSettings(model);
			const budgets = `reserve ${used.reserveTokens} + keep ${used.keepRecentTokens} tokens`;
			if (!compactionSettingsFit(used, model.contextWindow)) {
				warned.add(key);
				ctx.ui.notify(
					`Compaction budgets (${budgets}) leave too little of the ${model.contextWindow}-token window of ` +
						`${model.id}; compaction may repeat every turn. Lower compaction.reserveTokens and keepRecentTokens, ` +
						`or set compaction.modelOverrides["${model.provider}/${model.id}"].`,
					"warning",
				);
			} else if (
				used.reserveTokens !== configured.reserveTokens ||
				used.keepRecentTokens !== configured.keepRecentTokens
			) {
				warned.add(key);
				ctx.ui.notify(
					`Compaction budgets scaled to the ${model.contextWindow}-token window of ${model.id}: ${budgets}.`,
					"info",
				);
			}
		};

		pi.on("session_start", (_event, ctx) => {
			sessionStarted = true;
			reportBudget(ctx.model, ctx);
		});
		pi.on("model_select", (event, ctx) => reportBudget(event.model, ctx));

		pi.on("session_before_compact", (event) => {
			if (!enabled()) return undefined;
			const { preparation } = event;
			const ledger = foldLedger({
				branchEntries: event.branchEntries,
				messages: [...preparation.messagesToSummarize, ...preparation.turnPrefixMessages],
				previousSummary: preparation.previousSummary,
				note: event.customInstructions,
			});
			return {
				compaction: {
					summary: renderLedger(ledger),
					firstKeptEntryId: preparation.firstKeptEntryId,
					tokensBefore: preparation.tokensBefore,
					details: ledger,
				},
			};
		});

		pi.on("session_compact", (event, ctx) => {
			const ledger = event.compactionEntry.details;
			if (!isLedger(ledger) || ledger.idleCompactions < IDLE_COMPACTION_LIMIT) return;
			ctx.abort();
			ctx.ui.notify(
				`No progress over the last ${ledger.idleCompactions} compactions: no file changed, no check passed, ` +
					"no commit. szmelc-code stopped the run; tell the agent how to continue.",
				"warning",
			);
		});

		pi.on("turn_end", (event, ctx) => {
			const contextWindow = ctx.model?.contextWindow ?? 0;
			if (contextWindow <= 0 || !enabled()) return undefined;
			const edits = planEvictions(event.context.contextEntries, contextWindow);
			return edits.length > 0 ? { entries: edits } : undefined;
		});
	};
}

export default createContextLedgerExtension();
