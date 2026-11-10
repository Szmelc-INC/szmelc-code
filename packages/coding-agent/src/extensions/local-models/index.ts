/**
 * Local model servers as providers, found without configuration: Ollama, LM Studio and vLLM on their
 * default local addresses, or the ones OLLAMA_HOST, LMSTUDIO_BASE_URL and VLLM_BASE_URL name. Models
 * without native tool calling get tools through the prompt. The CLI loads it as a built-in extension.
 */

import type { ExtensionFactory } from "../../core/extensions/types.ts";
import {
	configuredOllamaHost,
	createOllamaProvider,
	fetchOllamaCatalog,
	OLLAMA_PROVIDER_ID,
	ollamaServerUrl,
} from "./ollama.ts";
import { createLocalProvider, LM_STUDIO, normalizeServerUrl, VLLM } from "./openai-local.ts";
import { streamWithPromptedTools } from "./prompted-tools.ts";

/** The providers of the local model servers, refreshed together when their settings change. */
export const LOCAL_MODEL_PROVIDER_IDS: readonly string[] = [OLLAMA_PROVIDER_ID, LM_STUDIO.id, VLLM.id];

// Startup waits at most this long for the local servers (setting `localModels.startupProbeMs`); one that is
// not running refuses at once.
const STARTUP_PROBE_MS = 1000;
// Below this, the system prompt and tool definitions leave little room for the conversation.
const SMALL_CONTEXT = 16384;

export function createLocalModelsExtension(): ExtensionFactory {
	return async (pi) => {
		const settings = () => pi.getSettings().localModels ?? {};
		const startup = settings();
		const ollama = createOllamaProvider(settings);
		const backends = [...(startup.lmStudio === false ? [] : [LM_STUDIO]), ...(startup.vllm === false ? [] : [VLLM])];
		const locals = backends.map((backend) => ({
			backend,
			controller: createLocalProvider(backend, streamWithPromptedTools),
		}));

		// Read the catalogs now, so `--model ollama/<name>` resolves even on the first run and offline.
		const signal = AbortSignal.timeout(startup.startupProbeMs ?? STARTUP_PROBE_MS);
		const ollamaUrl = ollamaServerUrl(configuredOllamaHost(startup));
		await Promise.all([
			fetchOllamaCatalog(ollamaUrl, signal).then(
				(catalog) => ollama.setCatalog(catalog, ollamaUrl),
				() => {},
			),
			...locals.map(({ backend, controller }) => {
				const serverUrl = normalizeServerUrl(process.env[backend.urlEnv] || backend.defaultUrl);
				return backend.list(serverUrl, signal).then(
					(infos) => controller.setCatalog(infos, serverUrl),
					() => {},
				);
			}),
		]);
		pi.registerProvider(ollama.provider);
		for (const { controller } of locals) {
			pi.registerProvider(controller.provider);
		}

		// Ollama reports the context a model runs with only once it is loaded, so re-read it after each run.
		pi.on("agent_settled", (_event, ctx) => {
			if (ctx.model?.provider !== OLLAMA_PROVIDER_ID || settings().refreshAfterRun === false) return;
			void ctx.modelRegistry.refresh({ providers: [OLLAMA_PROVIDER_ID], allowNetwork: true }).catch(() => {});
		});

		pi.on("model_select", (event, ctx) => {
			const { model } = event;
			if (model.provider !== OLLAMA_PROVIDER_ID || model.contextWindow >= SMALL_CONTEXT) return;
			if (settings().smallContextWarning === false) return;
			ctx.ui.notify(
				`Ollama runs ${model.id} with ${model.contextWindow} tokens of context, too little for an agent. ` +
					"Start the Ollama server with OLLAMA_CONTEXT_LENGTH=65536 (or more).",
				"warning",
			);
		});
	};
}

export default createLocalModelsExtension();
