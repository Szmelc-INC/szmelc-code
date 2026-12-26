/**
 * Endless context for long runs on small local windows, behind the `context-ledger` experiment:
 * compaction rebuilds context from a work ledger without calling a model, old tool output is replaced
 * with stubs, a run stops after compactions that made no progress, and rolling compaction (rolling.ts)
 * replaces the oldest raw span with a one-liner written in the background. The CLI loads it as a built-in
 * extension. The notice about compaction budgets scaled to, or not fitting, the window is always on.
 */

import { basename } from "node:path";
import type { Model } from "@earendil-works/pi-ai";
import { compactionSettingsFit } from "../../core/compaction/index.ts";
import type { ExtensionContext, ExtensionFactory } from "../../core/extensions/types.ts";
import { SettingsManager } from "../../core/settings-manager.ts";
import { isExperimentEnabled } from "../../szmelc/experiments.ts";
import { planEvictions } from "./eviction.ts";
import { foldLedger, isLedger, renderLedger } from "./ledger.ts";
import {
	appendMemoryLines,
	MEMORY_MESSAGE_TYPE,
	memoryFilePath,
	memoryMessage,
	RollingCompactor,
	readMemoryForReinjection,
	resolveRollingConfig,
	rolledMessages,
} from "./rolling.ts";
import { createModelSummarizer } from "./rolling-summarizer.ts";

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
		const rollingConfig = () => resolveRollingConfig(pi.getSettings());
		const rollingOn = (): boolean => enabled() && rollingConfig().enabled;
		let latest: ExtensionContext | undefined;
		let memoryPath: string | undefined;
		let memoryHeader = "";
		let notified = false;
		const rolling = new RollingCompactor({
			summarize: (request) => {
				if (!latest) throw new Error("rolling compaction: no session");
				const ctx = latest;
				return createModelSummarizer({
					modelRef: rollingConfig().model,
					currentModel: () => ctx.model,
					registry: ctx.modelRegistry,
				})(request);
			},
			record: (line) => {
				if (memoryPath) appendMemoryLines(memoryPath, [line], memoryHeader);
			},
		});
		const bindSession = (ctx: ExtensionContext): void => {
			latest = ctx;
			const manager = ctx.sessionManager;
			const id = manager.getSessionId();
			memoryPath = memoryFilePath(rollingConfig(), {
				file: manager.getSessionFile(),
				id,
				dir: manager.getSessionDir(),
			});
			memoryHeader = `session memory ${id} (${ctx.cwd}); one line per compacted span, append-only`;
		};
		const reinject = (path: string | undefined, carry: boolean): void => {
			const config = rollingConfig();
			if (!path || !config.reinject || !rollingOn()) return;
			const lines = readMemoryForReinjection(path, config.reinjectMaxTokens);
			if (lines.length === 0) return;
			// Carried lines go into the new session's file too, so the next /new still has them.
			if (carry && memoryPath && memoryPath !== path) {
				appendMemoryLines(memoryPath, [`# carried from ${path}`, ...lines], memoryHeader);
			}
			pi.sendMessage(
				{ customType: MEMORY_MESSAGE_TYPE, content: memoryMessage(lines), display: false },
				{ triggerTurn: false },
			);
		};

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

		pi.on("session_start", (event, ctx) => {
			sessionStarted = true;
			rolling.cancel();
			bindSession(ctx);
			reportBudget(ctx.model, ctx);
			if (event.reason === "new" && event.previousSessionFile) {
				reinject(previousMemoryPath(event.previousSessionFile, rollingConfig().memoryFile), true);
			}
		});
		pi.on("session_shutdown", () => rolling.cancel());
		pi.on("model_select", (event, ctx) => reportBudget(event.model, ctx));

		pi.on("session_before_compact", (event) => {
			if (!enabled()) return undefined;
			const { preparation } = event;
			const ledger = foldLedger({
				branchEntries: event.branchEntries,
				messages: [
					...rolledMessages(event.branchEntries),
					...preparation.messagesToSummarize,
					...preparation.turnPrefixMessages,
				],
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
			rolling.cancel();
			reinject(memoryPath, false);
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
			if (!memoryPath) bindSession(ctx);
			latest = ctx;
			const edits = planEvictions(event.context.contextEntries, contextWindow);
			if (rollingOn()) {
				// Never waits for a model: a finished span lands now, the next one starts in the background.
				const spansBefore = rolling.stats.spans;
				edits.push(...rolling.onTurnEnd(event.context.contextEntries, rollingConfig()));
				if (rolling.stats.spans > spansBefore && !notified) {
					notified = true;
					ctx.ui.notify(
						`Rolling compaction: old history becomes one-liners in the background (memory: ${memoryPath}).`,
						"info",
					);
				}
			}
			return edits.length > 0 ? { entries: edits } : undefined;
		});
	};
}

/** The memory file of the session a /new left, for both the default and a `{session}` path. */
export function previousMemoryPath(previousSessionFile: string, memoryFile: string): string {
	const id =
		basename(previousSessionFile)
			.replace(/\.jsonl$/, "")
			.split("_")
			.pop() ?? "";
	return memoryFilePath({ memoryFile }, { file: previousSessionFile, id, dir: "" });
}

export default createContextLedgerExtension();
