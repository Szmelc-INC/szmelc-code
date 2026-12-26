// The settings szmelc-code adds to /settings: ones settings.json already accepts but upstream shows no UI for,
// the local model servers, and the experimental features.
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { Container, Input, Spacer, Text } from "@earendil-works/pi-tui";
import { DEFAULT_THINKING_LEVEL, THINKING_LEVEL_OPTIONS } from "../core/defaults.ts";
import type { SettingsManager } from "../core/settings-manager.ts";
import { resolveRollingConfig } from "../extensions/context-ledger/rolling.ts";
import { theme } from "../modes/interactive/theme/theme.ts";
import { EXPERIMENTS, isExperimentEnabled } from "./experiments.ts";
import type { ExtraSettingItem, SettingsTabId } from "./settings-tabs.ts";

/** What the added settings need from the running app. */
export interface ExtraSettingsContext {
	settingsManager: SettingsManager;
	/** Re-read the local model servers' model lists, after their address or context changed. */
	refreshLocalModels: () => void;
}

const RESTART = " Applies after a restart.";
const DEFAULT_LABEL = "default";

/** Every added setting, in the order each tab lists them. */
export function szmelcSettingItems(ctx: ExtraSettingsContext): ExtraSettingItem[] {
	return [
		...modelItems(ctx),
		...contextItems(ctx),
		...networkItems(ctx),
		...interfaceItems(ctx),
		...localItems(ctx),
	].concat(experimentItems(ctx.settingsManager));
}

/** The Experiments tab, also shown on its own by /experiments. */
export function experimentItems(settingsManager: SettingsManager): ExtraSettingItem[] {
	const settings = settingsManager.getSettings();
	return EXPERIMENTS.map((experiment) =>
		toggle(
			"experiments",
			`experiment:${experiment.id}`,
			experiment.label,
			experiment.description,
			isExperimentEnabled(settings, experiment.id),
			(enabled) => settingsManager.setNestedSetting("experiments", experiment.id, enabled),
		),
	);
}

function modelItems({ settingsManager }: ExtraSettingsContext): ExtraSettingItem[] {
	return [
		choice(
			"models",
			"default-thinking-level",
			"Default thinking level",
			"Thinking level new sessions start with, unless a per-model level applies.",
			settingsManager.getDefaultThinkingLevel() ?? DEFAULT_THINKING_LEVEL,
			[...THINKING_LEVEL_OPTIONS],
			(level) => settingsManager.setDefaultThinkingLevel(level as ThinkingLevel),
		),
	];
}

function contextItems({ settingsManager }: ExtraSettingsContext): ExtraSettingItem[] {
	const compaction = settingsManager.getCompactionSettings();
	return [
		tokens(
			"compaction-reserve-tokens",
			"Compaction reserve",
			"Tokens kept free for the model's reply; compaction starts when the context would cut into them.",
			compaction.reserveTokens,
			[4096, 8192, 16384, 32768],
			(value) => settingsManager.setNestedSetting("compaction", "reserveTokens", value),
		),
		tokens(
			"compaction-keep-recent-tokens",
			"Compaction keeps recent",
			"Tokens of the latest messages compaction keeps verbatim instead of summarizing.",
			compaction.keepRecentTokens,
			[8000, 12000, 20000, 40000],
			(value) => settingsManager.setNestedSetting("compaction", "keepRecentTokens", value),
		),
		...rollingItems(settingsManager),
		choice(
			"context",
			"branch-summary-prompt",
			"Branch summary prompt",
			"Whether leaving a branch in /tree asks to summarize it; 'skip' leaves branches without a summary.",
			settingsManager.getBranchSummarySkipPrompt() ? "skip" : "ask",
			["ask", "skip"],
			(value) => settingsManager.setNestedSetting("branchSummary", "skipPrompt", value === "skip"),
		),
	];
}

/** Rolling compaction, part of the context-ledger experiment. */
function rollingItems(settingsManager: SettingsManager): ExtraSettingItem[] {
	const rolling = resolveRollingConfig(settingsManager.getSettings());
	const tier = (name: "short" | "long") => rolling.tiers.find((t) => t.name === name);
	const set = (key: string, value: unknown) => settingsManager.setNestedSetting("rollingCompaction", key, value);
	const off = "off";
	return [
		toggle(
			"context",
			"rolling-compaction",
			"Rolling compaction",
			"With the Endless context experiment on: the oldest raw history becomes one-liners written in the background, and every line goes to the session memory file.",
			rolling.enabled,
			(enabled) => set("enabled", enabled),
		),
		choice(
			"context",
			"rolling-compaction-model",
			"Rolling compaction model",
			"Model that writes the one-liners: 'same' (the session's model, no model swap on one GPU), 'none' (extractive, no model), or provider/model. Local models wait for the GPU quiet gate.",
			rolling.model,
			withCurrent(["same", "none", "ollama/qwen3.5:4b", "ollama/lfm3:latest"], rolling.model),
			(value) => set("model", value),
		),
		tokens(
			"rolling-compaction-short-at",
			"Rolling: short lines from",
			"Context tokens above which the oldest short span becomes a very short line.",
			tier("short")?.at ?? 0,
			[16384, 32768, 49152],
			(value) => set("shortAt", value),
		),
		tokens(
			"rolling-compaction-short-span",
			"Rolling: short span",
			"Raw tokens one short line replaces.",
			tier("short")?.span ?? 0,
			[4096, 8192, 12288],
			(value) => set("shortSpan", value),
		),
		choice(
			"context",
			"rolling-compaction-long-at",
			"Rolling: long lines from",
			"Context tokens above which the oldest long span becomes a longer line; 'off' keeps short lines only.",
			tier("long") ? String(tier("long")?.at) : off,
			withCurrent([off, "49152", "65536", "98304"], tier("long") ? String(tier("long")?.at) : off),
			(value) => set("longAt", value === off ? 0 : Number(value)),
		),
		tokens(
			"rolling-compaction-long-span",
			"Rolling: long span",
			"Raw tokens one long line replaces.",
			tier("long")?.span ?? settingsManager.getSettings().rollingCompaction?.longSpan ?? 16384,
			[8192, 16384, 24576],
			(value) => set("longSpan", value),
		),
		tokens(
			"rolling-compaction-keep-recent",
			"Rolling: keeps recent",
			"Tokens of the latest messages that always stay raw.",
			rolling.keepRecentTokens,
			[8192, 16384, 24576],
			(value) => set("keepRecentTokens", value),
		),
		toggle(
			"context",
			"rolling-compaction-reinject",
			"Rolling: bring memory back",
			"After a full compaction or /new, the newest lines of the session memory file come back into context.",
			rolling.reinject,
			(enabled) => set("reinject", enabled),
		),
	];
}

function networkItems({ settingsManager }: ExtraSettingsContext): ExtraSettingItem[] {
	const retry = settingsManager.getRetrySettings();
	return [
		toggle(
			"network",
			"retry-enabled",
			"Retry failed requests",
			"Retry a model request after an overload, rate limit or dropped connection.",
			retry.enabled,
			(enabled) => settingsManager.setRetryEnabled(enabled),
		),
		choice(
			"network",
			"retry-max-retries",
			"Retry attempts",
			"How many times a failed request is retried.",
			String(retry.maxRetries),
			withCurrent(["1", "2", "3", "5", "10"], String(retry.maxRetries)),
			(value) => settingsManager.setNestedSetting("retry", "maxRetries", Number(value)),
		),
		choice(
			"network",
			"retry-base-delay",
			"Retry base delay",
			"Delay before the first retry; each further retry waits twice as long.",
			`${retry.baseDelayMs} ms`,
			withCurrent(["1000 ms", "2000 ms", "5000 ms"], `${retry.baseDelayMs} ms`),
			(value) => settingsManager.setNestedSetting("retry", "baseDelayMs", Number.parseInt(value, 10)),
		),
	];
}

function interfaceItems({ settingsManager }: ExtraSettingsContext): ExtraSettingItem[] {
	const terminal = settingsManager.getSettings().terminal ?? {};
	const indent = String(settingsManager.getCodeBlockIndent().length);
	return [
		choice(
			"interface",
			"code-block-indent",
			"Code block indent",
			"Spaces before each line of a code block in messages; applies to new messages.",
			indent,
			withCurrent(["0", "2", "4"], indent),
			(value) => settingsManager.setNestedSetting("markdown", "codeBlockIndent", " ".repeat(Number(value))),
		),
		terminalChoice(
			settingsManager,
			"hyperlinks",
			"Terminal hyperlinks",
			"Make links clickable (OSC 8).",
			terminal.hyperlinks,
			["auto", "true", "false"],
		),
		terminalChoice(settingsManager, "trueColor", "Terminal true color", "Use 24-bit colors.", terminal.trueColor, [
			"auto",
			"true",
			"false",
		]),
		terminalChoice(
			settingsManager,
			"images",
			"Terminal image protocol",
			"How inline images are drawn.",
			terminal.images,
			["auto", "kitty", "iterm2", "false"],
		),
	];
}

function terminalChoice(
	settingsManager: SettingsManager,
	key: "hyperlinks" | "trueColor" | "images",
	label: string,
	description: string,
	current: string | boolean | undefined,
	values: string[],
): ExtraSettingItem {
	return choice(
		"interface",
		`terminal-${key}`,
		label,
		description + RESTART,
		String(current ?? "auto"),
		values,
		(value) =>
			settingsManager.setNestedSetting("terminal", key, value === "auto" ? undefined : parseBooleanOr(value)),
	);
}

function localItems({ settingsManager, refreshLocalModels }: ExtraSettingsContext): ExtraSettingItem[] {
	const local = settingsManager.getSettings().localModels ?? {};
	const setLocal = (key: string, value: unknown) => settingsManager.setNestedSetting("localModels", key, value);
	const context = local.ollamaContextLength ? String(local.ollamaContextLength) : DEFAULT_LABEL;
	return [
		{
			tab: "local",
			item: {
				id: "ollama-host",
				label: "Ollama server",
				description:
					"Address of the Ollama server, such as http://127.0.0.1:11434. OLLAMA_HOST and a server saved with /login take precedence.",
				currentValue: local.ollamaHost ?? DEFAULT_LABEL,
				submenu: (currentValue, done) =>
					new TextInputSubmenu(
						"Ollama server",
						"Enter the server address; leave it empty for the default.",
						currentValue === DEFAULT_LABEL ? "" : currentValue,
						(value) => done(value.trim() || DEFAULT_LABEL),
						() => done(),
					),
			},
			apply: (value) => {
				setLocal("ollamaHost", value === DEFAULT_LABEL ? undefined : value);
				refreshLocalModels();
			},
		},
		choice(
			"local",
			"ollama-context-length",
			"Ollama context estimate",
			"Context assumed for Ollama models that are not loaded yet, until Ollama reports the real one. It does not change what Ollama loads; start the server with OLLAMA_CONTEXT_LENGTH for that.",
			context,
			withCurrent([DEFAULT_LABEL, "8192", "16384", "32768", "65536", "131072"], context),
			(value) => {
				setLocal("ollamaContextLength", value === DEFAULT_LABEL ? undefined : Number(value));
				refreshLocalModels();
			},
		),
		toggle(
			"local",
			"ollama-small-context-warning",
			"Small context warning",
			"Warn when an Ollama model runs with too little context for an agent.",
			local.smallContextWarning ?? true,
			(enabled) => setLocal("smallContextWarning", enabled),
		),
		toggle(
			"local",
			"ollama-refresh-after-run",
			"Re-read context after runs",
			"Ask Ollama for the context of the model after each run, since it reports it only once loaded.",
			local.refreshAfterRun ?? true,
			(enabled) => setLocal("refreshAfterRun", enabled),
		),
		choice(
			"local",
			"local-startup-probe",
			"Startup wait for servers",
			`How long startup waits for local model servers that are slow to answer.${RESTART}`,
			`${local.startupProbeMs ?? 1000} ms`,
			withCurrent(["250 ms", "500 ms", "1000 ms", "2000 ms", "5000 ms"], `${local.startupProbeMs ?? 1000} ms`),
			(value) => setLocal("startupProbeMs", Number.parseInt(value, 10)),
		),
		toggle(
			"local",
			"local-lmstudio",
			"LM Studio",
			`Look for an LM Studio server.${RESTART}`,
			local.lmStudio ?? true,
			(enabled) => setLocal("lmStudio", enabled),
		),
		toggle("local", "local-vllm", "vLLM", `Look for a vLLM server.${RESTART}`, local.vllm ?? true, (enabled) =>
			setLocal("vllm", enabled),
		),
		choice(
			"local",
			"local-refresh",
			"Refresh model list",
			"Read the model lists of the local servers again.",
			"press Enter",
			["press Enter"],
			() => refreshLocalModels(),
		),
	];
}

function toggle(
	tab: SettingsTabId,
	id: string,
	label: string,
	description: string,
	enabled: boolean,
	apply: (enabled: boolean) => void,
): ExtraSettingItem {
	return choice(tab, id, label, description, enabled ? "true" : "false", ["true", "false"], (value) =>
		apply(value === "true"),
	);
}

function tokens(
	id: string,
	label: string,
	description: string,
	current: number,
	presets: number[],
	apply: (value: number) => void,
): ExtraSettingItem {
	const values = withCurrent(presets.map(String), String(current));
	return choice("context", id, label, description, String(current), values, (value) => apply(Number(value)));
}

function choice(
	tab: SettingsTabId,
	id: string,
	label: string,
	description: string,
	currentValue: string,
	values: string[],
	apply: (value: string) => void,
): ExtraSettingItem {
	return { tab, item: { id, label, description, currentValue, values }, apply };
}

/** The presets, plus a value from settings.json that is not one of them, so cycling keeps it reachable. */
function withCurrent(values: string[], current: string): string[] {
	return values.includes(current) ? values : [current, ...values];
}

function parseBooleanOr(value: string): string | boolean {
	if (value === "true") return true;
	if (value === "false") return false;
	return value;
}

/** A submenu with one text field: Enter keeps the text, Escape goes back unchanged. */
class TextInputSubmenu extends Container {
	private readonly input: Input;

	constructor(
		title: string,
		description: string,
		value: string,
		onSubmit: (value: string) => void,
		onCancel: () => void,
	) {
		super();
		this.input = new Input();
		this.input.setValue(value);
		this.input.focused = true;
		this.input.onSubmit = onSubmit;
		this.input.onEscape = onCancel;
		this.addChild(new Text(theme.bold(theme.fg("accent", title)), 0, 0));
		this.addChild(new Spacer(1));
		this.addChild(new Text(theme.fg("muted", description), 0, 0));
		this.addChild(new Spacer(1));
		this.addChild(this.input);
		this.addChild(new Spacer(1));
		this.addChild(new Text(theme.fg("dim", "Enter to save · Esc to cancel"), 0, 0));
	}

	handleInput(data: string): void {
		this.input.handleInput(data);
	}
}
