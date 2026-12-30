/**
 * Local OpenAI-compatible servers as providers: LM Studio (models and context from `GET /api/v0/models`)
 * and vLLM (`GET /v1/models` with `max_model_len`). No key is needed; the URL comes from an environment
 * variable or `/login`, else the server's default local address.
 */

import {
	type ApiKeyCredential,
	type AuthResult,
	isModelType,
	type Model,
	type Provider,
	type ProviderStreamOptions,
	type RefreshModelsContext,
} from "@earendil-works/pi-ai";
import { stream, streamSimple } from "@earendil-works/pi-ai/compat";

/** One kind of local server. */
export interface LocalOpenAIBackend {
	id: string;
	name: string;
	defaultUrl: string;
	/** Environment variable holding the server URL, without `/v1`. */
	urlEnv: string;
	/** Read the server's models. */
	list(serverUrl: string, signal: AbortSignal): Promise<LocalModelInfo[]>;
}

/** What a server reports about one model. */
export interface LocalModelInfo {
	id: string;
	contextWindow?: number;
	vision?: boolean;
	/** False when the server says the model cannot call tools. */
	tools?: boolean;
	/** False for embedding models. */
	chat?: boolean;
}

const DEFAULT_CONTEXT = 32768;
const MAX_OUTPUT_TOKENS = 32768;

/** LM Studio: `/api/v0/models` reports type, loaded context and tool use. */
export const LM_STUDIO: LocalOpenAIBackend = {
	id: "lmstudio",
	name: "LM Studio",
	defaultUrl: "http://127.0.0.1:1234",
	urlEnv: "LMSTUDIO_BASE_URL",
	async list(serverUrl, signal) {
		const data = await fetchJson<{
			data?: Array<{
				id: string;
				type?: string;
				loaded_context_length?: number;
				max_context_length?: number;
				capabilities?: string[];
			}>;
		}>(`${serverUrl}/api/v0/models`, signal);
		return (data.data ?? []).map((model) => ({
			id: model.id,
			contextWindow: model.loaded_context_length ?? model.max_context_length,
			vision: model.type === "vlm",
			tools: model.capabilities ? model.capabilities.includes("tool_use") : undefined,
			chat: model.type !== "embeddings",
		}));
	},
};

/** vLLM: `/v1/models` reports `max_model_len`, the context the server was started with. */
export const VLLM: LocalOpenAIBackend = {
	id: "vllm",
	name: "vLLM",
	defaultUrl: "http://127.0.0.1:8000",
	urlEnv: "VLLM_BASE_URL",
	async list(serverUrl, signal) {
		const data = await fetchJson<{ data?: Array<{ id: string; max_model_len?: number }> }>(
			`${serverUrl}/v1/models`,
			signal,
		);
		return (data.data ?? []).map((model) => ({ id: model.id, contextWindow: model.max_model_len }));
	},
};

/** WRAPI: free web AI chats through a hidden Chromium. `/v1/models` lists the site drivers, `auto`, `pool`
 *  and the chain models (a chain runs when its model id is picked). No native tool calling: tools arrive
 *  through the prompt, like every other backend that reports `tools: false`. */
export const WRAPI: LocalOpenAIBackend = {
	id: "wrapi",
	name: "WRAPI",
	defaultUrl: "http://127.0.0.1:8787",
	urlEnv: "WRAPI_BASE_URL",
	async list(serverUrl, signal) {
		const data = await fetchJson<{ data?: Array<{ id: string }> }>(`${serverUrl}/v1/models`, signal);
		return (data.data ?? []).map((model) => ({ id: model.id, tools: false }));
	},
};

/** szmelc-router: the Szmelc stack's one endpoint (`SZMELC_ROUTER_URL`, port 8788; 8787 is WRAPI). Lists its
 *  route aliases (`auto`, `fast`, `code`, …; their sources call tools natively) and WRAPI's web chats inside it
 *  as `wrapi/auto` and `wrapi/pool` (tools through the prompt). Its full catalog of upstream models stays out
 *  of the picker: well over a thousand ids. */
export const SZMELC_ROUTER: LocalOpenAIBackend = {
	id: "szmelc-router",
	name: "szmelc-router",
	defaultUrl: "http://127.0.0.1:8788",
	urlEnv: "SZMELC_ROUTER_URL",
	async list(serverUrl, signal) {
		const data = await fetchJson<{ data?: Array<{ id: string; owned_by?: string }> }>(
			`${serverUrl}/v1/models`,
			signal,
		);
		const aliases = (data.data ?? [])
			.filter((model) => model.owned_by?.startsWith("szmelc-router"))
			.map((model): LocalModelInfo => ({ id: model.id }));
		return [...aliases, { id: "wrapi/auto", tools: false }, { id: "wrapi/pool", tools: false }];
	},
};

async function fetchJson<T>(url: string, signal: AbortSignal): Promise<T> {
	const response = await fetch(url, { signal });
	if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
	return (await response.json()) as T;
}

/** Normalize a configured URL: no trailing slash and no `/v1`. */
export function normalizeServerUrl(url: string): string {
	return url.trim().replace(/\/+$/, "").replace(/\/v1$/, "");
}

/** Convert a reported model to a pi chat model. */
export function toLocalModel(
	backend: LocalOpenAIBackend,
	info: LocalModelInfo,
	serverUrl: string,
): Model<"openai-completions"> {
	const contextWindow = info.contextWindow && info.contextWindow > 0 ? info.contextWindow : DEFAULT_CONTEXT;
	return {
		id: info.id,
		name: info.id,
		api: "openai-completions",
		provider: backend.id,
		baseUrl: `${serverUrl}/v1`,
		reasoning: false,
		input: info.vision ? ["text", "image"] : ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow,
		maxTokens: Math.min(MAX_OUTPUT_TOKENS, Math.floor(contextWindow / 2)),
		compat: {
			supportsStore: false,
			supportsDeveloperRole: false,
			supportsReasoningEffort: false,
			supportsUsageInStreaming: true,
			supportsStrictMode: false,
			maxTokensField: "max_tokens",
		},
	};
}

/** Controls a local server provider. */
export interface LocalProviderController {
	provider: Provider<"openai-completions">;
	setCatalog(models: LocalModelInfo[], serverUrl: string): void;
}

/** Create a provider for one kind of local server; models appear after `setCatalog` or a refresh. */
export function createLocalProvider(
	backend: LocalOpenAIBackend,
	streamPromptedTools: Provider<"openai-completions">["streamSimple"],
): LocalProviderController {
	let models: readonly Model<"openai-completions">[] = [];
	let prompted = new Set<string>();

	const setCatalog = (infos: LocalModelInfo[], serverUrl: string): void => {
		const chat = infos.filter((info) => info.chat !== false);
		models = chat.map((info) => toLocalModel(backend, info, serverUrl));
		prompted = new Set(chat.filter((info) => info.tools === false).map((info) => info.id));
	};

	const serverUrlOf = (credential: ApiKeyCredential | undefined): string => {
		const stored = credential?.env?.[backend.urlEnv];
		const configured = typeof stored === "string" && stored ? stored : process.env[backend.urlEnv];
		return normalizeServerUrl(configured || backend.defaultUrl);
	};

	const provider: Provider<"openai-completions"> = {
		id: backend.id,
		name: backend.name,
		baseUrl: `${backend.defaultUrl}/v1`,
		auth: {
			apiKey: {
				name: `${backend.name} server`,
				login: async (interaction): Promise<ApiKeyCredential> => {
					const entered = await interaction.prompt({
						type: "text",
						message: `${backend.name} server URL`,
						placeholder: serverUrlOf(undefined),
					});
					const serverUrl = normalizeServerUrl(entered || serverUrlOf(undefined));
					await backend.list(serverUrl, interaction.signal);
					return { type: "api_key", env: { [backend.urlEnv]: serverUrl } };
				},
				check: async ({ credential }) => ({
					type: "api_key",
					source: credential
						? "stored credential"
						: process.env[backend.urlEnv]
							? backend.urlEnv
							: "local default",
				}),
				resolve: async ({ credential }): Promise<AuthResult> => {
					const serverUrl = serverUrlOf(credential);
					return {
						auth: { apiKey: credential?.key ?? backend.id, baseUrl: `${serverUrl}/v1` },
						env: { ...credential?.env, [backend.urlEnv]: serverUrl },
						source: credential ? "stored credential" : "local default",
					};
				},
			},
		},
		getModels: () => models,
		refreshModels: async (context: RefreshModelsContext): Promise<void> => {
			if (context.stored && models.length === 0) {
				const restored = context.stored.models.filter(
					(model): model is Model<"openai-completions"> =>
						model.provider === backend.id && isModelType(model, "chat") && model.api === "openai-completions",
				);
				if (
					!(await context.publish({
						update: () => {
							models = restored;
						},
					}))
				) {
					return;
				}
			}
			const serverUrl = serverUrlOf(context.credential?.type === "api_key" ? context.credential : undefined);
			let infos: LocalModelInfo[];
			try {
				infos = await backend.list(serverUrl, AbortSignal.any([context.signal, AbortSignal.timeout(3000)]));
			} catch {
				// Not running: keep the stored models without reporting an error on every start.
				return;
			}
			if (context.signal.aborted) return;
			const refreshed = infos
				.filter((info) => info.chat !== false)
				.map((info) => toLocalModel(backend, info, serverUrl));
			await context.publish({
				persist: { models: refreshed, checkedAt: Date.now() },
				update: () => setCatalog(infos, serverUrl),
			});
		},
		stream: (model, context, options) => stream(model, context, options as ProviderStreamOptions | undefined),
		streamSimple: (model, context, options) =>
			prompted.has(model.id) ? streamPromptedTools(model, context, options) : streamSimple(model, context, options),
	};

	return { provider, setCatalog };
}
