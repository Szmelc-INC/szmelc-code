/**
 * Ollama as a provider: models from `GET /api/tags` (capabilities, trained context) and `GET /api/ps`
 * (the context loaded models run with), served through Ollama's OpenAI-compatible `/v1` endpoint.
 */

import {
	type ApiKeyCredential,
	type AuthContext,
	type AuthResult,
	isModelType,
	type Model,
	type Provider,
	type ProviderStreamOptions,
	type RefreshModelsContext,
} from "@earendil-works/pi-ai";
import { stream, streamSimple } from "@earendil-works/pi-ai/compat";
import type { LocalModelsSettings } from "../../core/settings-manager.ts";
import { streamWithPromptedTools } from "./prompted-tools.ts";

export const OLLAMA_PROVIDER_ID = "ollama";
const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";

/** A model as `GET /api/tags` lists it. */
export interface OllamaTag {
	name: string;
	capabilities?: string[];
	details?: { context_length?: number; parameter_size?: string; family?: string };
}

/** A loaded model as `GET /api/ps` lists it. */
export interface OllamaRunningModel {
	name: string;
	context_length?: number;
}

/** What one catalog read found. */
export interface OllamaCatalog {
	tags: OllamaTag[];
	running: OllamaRunningModel[];
}

/** The server URL from OLLAMA_HOST ("0.0.0.0:11434", "host", "http://host:port") or the local default. */
export function ollamaServerUrl(host: string | undefined): string {
	const value = host?.trim();
	if (!value) return DEFAULT_OLLAMA_URL;
	const hasScheme = /^https?:\/\//.test(value);
	const url = new URL(hasScheme ? value : `http://${value}`);
	// OLLAMA_HOST names the address the server binds; 0.0.0.0 is reached through loopback.
	if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1";
	// Ollama's own convention: "host" without a scheme or port means port 11434.
	if (!hasScheme && !url.port) url.port = "11434";
	return url.origin;
}

/** Read the model list and the loaded models. */
export async function fetchOllamaCatalog(serverUrl: string, signal: AbortSignal): Promise<OllamaCatalog> {
	const [tags, running] = await Promise.all([
		fetchJson<{ models?: OllamaTag[] }>(`${serverUrl}/api/tags`, signal),
		fetchJson<{ models?: OllamaRunningModel[] }>(`${serverUrl}/api/ps`, signal).catch(() => ({ models: [] })),
	]);
	return { tags: tags.models ?? [], running: running.models ?? [] };
}

async function fetchJson<T>(url: string, signal: AbortSignal): Promise<T> {
	const response = await fetch(url, { signal });
	if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
	return (await response.json()) as T;
}

// Ollama truncates the oldest tokens without an error when a prompt exceeds the context a model was
// loaded with, so an unloaded model is assumed to get no more than this unless the user says otherwise.
const UNKNOWN_RUNTIME_CONTEXT = 32768;
const FALLBACK_TRAINED_CONTEXT = 8192;
const MAX_OUTPUT_TOKENS = 32768;

/**
 * The context a model gets: its loaded context, else the last one seen, else a cautious estimate from
 * OLLAMA_CONTEXT_LENGTH, then the `assumed` setting, then a built-in default.
 */
export function ollamaContextWindow(
	tag: OllamaTag,
	running: OllamaRunningModel | undefined,
	cached?: number,
	assumed?: number,
): number {
	if (running?.context_length && running.context_length > 0) return running.context_length;
	if (cached && cached > 0) return cached;
	const trained = tag.details?.context_length ?? FALLBACK_TRAINED_CONTEXT;
	const fromEnv = Number(process.env.OLLAMA_CONTEXT_LENGTH);
	const configured = Number.isSafeInteger(fromEnv) && fromEnv > 0 ? fromEnv : assumed;
	return Math.min(trained, configured && configured > 0 ? configured : UNKNOWN_RUNTIME_CONTEXT);
}

/** Whether a model can chat; embedding and decision models cannot. */
export function isOllamaChatModel(tag: OllamaTag): boolean {
	return tag.capabilities === undefined || tag.capabilities.includes("completion");
}

/** Whether Ollama accepts tool definitions for a model; others get tools through the prompt. */
export function ollamaSupportsTools(tag: OllamaTag): boolean {
	return tag.capabilities?.includes("tools") === true;
}

/** Convert a listed model to a pi chat model served through `/v1`. */
export function toOllamaModel(tag: OllamaTag, serverUrl: string, contextWindow: number): Model<"openai-completions"> {
	const reasoning = tag.capabilities?.includes("thinking") === true;
	return {
		id: tag.name,
		name: tag.details?.parameter_size ? `${tag.name} (${tag.details.parameter_size})` : tag.name,
		api: "openai-completions",
		provider: OLLAMA_PROVIDER_ID,
		baseUrl: `${serverUrl}/v1`,
		reasoning,
		// Ollama maps reasoning_effort onto `think`; "none" turns thinking off.
		...(reasoning && {
			thinkingLevelMap: { off: "none", minimal: "low", low: "low", medium: "medium", high: "high", xhigh: null },
		}),
		input: tag.capabilities?.includes("vision") ? ["text", "image"] : ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow,
		maxTokens: Math.min(MAX_OUTPUT_TOKENS, Math.floor(contextWindow / 2)),
		compat: {
			supportsStore: false,
			supportsDeveloperRole: false,
			supportsReasoningEffort: reasoning,
			supportsUsageInStreaming: true,
			supportsStrictMode: false,
			maxTokensField: "max_tokens",
		},
	};
}

/** Controls an Ollama provider: the models it lists. */
export interface OllamaProviderController {
	provider: Provider<"openai-completions">;
	setCatalog(catalog: OllamaCatalog, serverUrl: string): void;
}

/**
 * Create the Ollama provider. Models appear after `setCatalog` or a catalog refresh. `settings` is read on
 * every use, so a changed server address or context estimate applies at the next refresh.
 */
export function createOllamaProvider(settings: () => LocalModelsSettings = () => ({})): OllamaProviderController {
	let models: readonly Model<"openai-completions">[] = [];
	// Models Ollama reports without tool support (for example Bielik or dolphin-mixtral).
	let promptedToolModels = new Set<string>();

	const build = (catalog: OllamaCatalog, serverUrl: string, cached: Map<string, number>) => {
		const chat = catalog.tags.filter(isOllamaChatModel);
		const running = new Map(catalog.running.map((model) => [model.name, model]));
		return {
			models: chat.map((tag) =>
				toOllamaModel(
					tag,
					serverUrl,
					ollamaContextWindow(tag, running.get(tag.name), cached.get(tag.name), settings().ollamaContextLength),
				),
			),
			promptedTools: new Set(chat.filter((tag) => !ollamaSupportsTools(tag)).map((tag) => tag.name)),
		};
	};

	const setCatalog = (catalog: OllamaCatalog, serverUrl: string): void => {
		const built = build(catalog, serverUrl, new Map(models.map((model) => [model.id, model.contextWindow])));
		models = built.models;
		promptedToolModels = built.promptedTools;
	};

	const provider: Provider<"openai-completions"> = {
		id: OLLAMA_PROVIDER_ID,
		name: "Ollama",
		baseUrl: `${DEFAULT_OLLAMA_URL}/v1`,
		auth: {
			apiKey: {
				name: "Ollama server",
				login: async (interaction): Promise<ApiKeyCredential> => {
					const entered = await interaction.prompt({
						type: "text",
						message: "Ollama server URL",
						placeholder: ollamaServerUrl(configuredOllamaHost(settings())),
					});
					const serverUrl = ollamaServerUrl(entered || configuredOllamaHost(settings()));
					await fetchOllamaCatalog(serverUrl, interaction.signal);
					return { type: "api_key", env: { OLLAMA_HOST: serverUrl } };
				},
				// A local server needs no key; without configuration the default address is used.
				check: async ({ credential }) => ({
					type: "api_key",
					source: credential
						? "stored credential"
						: process.env.OLLAMA_HOST
							? "OLLAMA_HOST"
							: settings().ollamaHost
								? "settings"
								: "local default",
				}),
				resolve: async ({ ctx, credential }): Promise<AuthResult> => {
					const serverUrl = await resolveServerUrl(ctx, credential, settings().ollamaHost);
					return {
						auth: { apiKey: credential?.key ?? "ollama", baseUrl: `${serverUrl}/v1` },
						env: { ...credential?.env, OLLAMA_HOST: serverUrl },
						source: credential ? "stored credential" : "local default",
					};
				},
			},
		},
		getModels: () => models,
		refreshModels: async (context: RefreshModelsContext): Promise<void> => {
			const cached = new Map<string, number>();
			if (context.stored) {
				const restored = context.stored.models.filter(
					(model): model is Model<"openai-completions"> =>
						model.provider === OLLAMA_PROVIDER_ID &&
						isModelType(model, "chat") &&
						model.api === "openai-completions",
				);
				for (const model of restored) cached.set(model.id, model.contextWindow);
				if (
					models.length === 0 &&
					!(await context.publish({
						update: () => {
							models = restored;
						},
					}))
				) {
					return;
				}
			}
			// A local server is not "the network": refresh even when startup network access is off.
			if (context.signal.aborted) return;
			const serverUrl = ollamaServerUrl(credentialHost(context.credential) ?? configuredOllamaHost(settings()));
			let catalog: OllamaCatalog;
			try {
				catalog = await fetchOllamaCatalog(serverUrl, AbortSignal.any([context.signal, AbortSignal.timeout(3000)]));
			} catch {
				// Not running: keep the stored models without reporting an error on every start.
				return;
			}
			if (context.signal.aborted) return;
			const built = build(catalog, serverUrl, cached);
			await context.publish({
				persist: { models: built.models, checkedAt: Date.now() },
				update: () => {
					models = built.models;
					promptedToolModels = built.promptedTools;
				},
			});
		},
		stream: (model, context, options) => stream(model, context, options as ProviderStreamOptions | undefined),
		streamSimple: (model, context, options) =>
			promptedToolModels.has(model.id)
				? streamWithPromptedTools(model, context, options)
				: streamSimple(model, context, options),
	};

	return { provider, setCatalog };
}

function credentialHost(credential: RefreshModelsContext["credential"]): string | undefined {
	const value = credential?.type === "api_key" ? credential.env?.OLLAMA_HOST : undefined;
	return typeof value === "string" && value.trim() ? value : undefined;
}

async function resolveServerUrl(
	ctx: AuthContext,
	credential: ApiKeyCredential | undefined,
	settingsHost: string | undefined,
): Promise<string> {
	const stored = credential?.env?.OLLAMA_HOST;
	if (typeof stored === "string" && stored) return ollamaServerUrl(stored);
	return ollamaServerUrl((await ctx.env("OLLAMA_HOST")) || settingsHost);
}

/** The server address without a /login credential: OLLAMA_HOST, else the `localModels.ollamaHost` setting. */
export function configuredOllamaHost(settings: LocalModelsSettings): string | undefined {
	return process.env.OLLAMA_HOST || settings.ollamaHost;
}
