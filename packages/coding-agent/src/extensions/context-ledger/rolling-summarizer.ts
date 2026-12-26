// The model side of rolling compaction: one short request per span to the configured (small) model.
// Local models are skipped while the GPU quiet gate is closed or not watched; the runner then writes an extractive line.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contentText, normalizeContext } from "@earendil-works/pi-ai";
import type { Api, Model } from "@earendil-works/pi-ai/compat";
import { completeSummarization, getSummarizationFailure } from "../../core/compaction/index.ts";
import type { ModelRegistry } from "../../core/model-registry.ts";
import type { Summarizer, SummaryRequest, SummaryResult } from "./rolling.ts";

const SYSTEM_PROMPT =
	"You compress spans of a coding agent's session into memory lines. You answer with exactly one line of plain text.";

export function summaryPrompt(request: Pick<SummaryRequest, "text" | "words">): string {
	return (
		`Write ONE line of at most ${request.words} words that records this span of a coding agent session: ` +
		"what was asked, what was done (files, commands, results), decisions, failures, and what is still open. " +
		"Keep names, paths and numbers exact. No preamble, no markdown, no line breaks.\n\n" +
		`<span>\n${request.text}\n</span>`
	);
}

/** "provider/modelId", split at the first slash; model ids may contain slashes and colons. */
export function parseModelRef(ref: string): { provider: string; id: string } | undefined {
	const slash = ref.indexOf("/");
	if (slash <= 0 || slash === ref.length - 1) return undefined;
	return { provider: ref.slice(0, slash), id: ref.slice(slash + 1) };
}

/** Whether a model runs on this machine (and so on the GPU the quiet gate protects). */
export function isLocalModel(model: Pick<Model<Api>, "provider" | "baseUrl">): boolean {
	if (/ollama|lmstudio|vllm|llama/i.test(model.provider)) return true;
	return /\/\/(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(model.baseUrl ?? "");
}

/** A state file older than this means no watcher runs (same rule as `agentic gpu-gate`). */
export const GATE_STALE_MS = 10_000;

/**
 * False when the gate's state file says the GPU is closed or is stale (no watcher): the gate never opens itself.
 * Without a state file (no gate on this machine) local models are always allowed.
 */
export function gpuGateOpen(stateFile = defaultGateFile(), now = Date.now()): boolean {
	if (!stateFile) return true;
	try {
		const state = JSON.parse(readFileSync(stateFile, "utf8")) as { open?: unknown; updated?: unknown };
		if (state.open === false) return false;
		const updated = typeof state.updated === "string" ? Date.parse(state.updated) : Number.NaN;
		return !(Number.isFinite(updated) && Math.abs(now - updated) > GATE_STALE_MS);
	} catch {
		return true;
	}
}

function defaultGateFile(): string | undefined {
	if (process.env.SZMELC_GPU_GATE_FILE !== undefined) return process.env.SZMELC_GPU_GATE_FILE || undefined;
	const runtime = process.env.XDG_RUNTIME_DIR;
	return runtime ? join(runtime, "gpu-gate.json") : undefined;
}

/** A summarizer for the `model` setting: "same", "none", or "provider/modelId". */
export function createModelSummarizer(options: {
	modelRef: string;
	currentModel: () => Model<Api> | undefined;
	registry: ModelRegistry;
	gateOpen?: () => boolean;
}): Summarizer {
	return async (request: SummaryRequest): Promise<SummaryResult> => {
		const model = resolveModel(options.modelRef, options.currentModel, options.registry);
		if (!model) throw new Error(`rolling compaction: no model for "${options.modelRef}"`);
		if (isLocalModel(model) && !(options.gateOpen ?? gpuGateOpen)()) {
			throw new Error("rolling compaction: GPU quiet gate is closed");
		}
		const auth = await options.registry.getApiKeyAndHeaders(model);
		if (!auth.ok) throw new Error(auth.error);
		const requestModel = auth.baseUrl ? { ...model, baseUrl: auth.baseUrl } : model;
		const context = normalizeContext({
			systemPrompt: SYSTEM_PROMPT,
			messages: [{ role: "user", content: [{ type: "text", text: summaryPrompt(request) }], timestamp: Date.now() }],
		});
		const response = await completeSummarization(requestModel, context, {
			apiKey: auth.apiKey,
			headers: auth.headers,
			env: auth.env,
			signal: request.signal,
			maxTokens: 4096,
			temperature: 0.2,
		});
		const failure = getSummarizationFailure(response, "Rolling compaction");
		if (failure) throw new Error(failure);
		return { text: contentText(response.content), source: model.id };
	};
}

function resolveModel(
	ref: string,
	currentModel: () => Model<Api> | undefined,
	registry: ModelRegistry,
): Model<Api> | undefined {
	if (ref === "none") return undefined;
	if (ref === "same") return currentModel();
	const parsed = parseModelRef(ref);
	return parsed ? registry.find(parsed.provider, parsed.id) : undefined;
}
