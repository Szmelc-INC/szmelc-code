import type { Model, OpenAICompletionsCompat } from "../../src/types.ts";
import { defineProvider, mergeThinking } from "../define.ts";

const COMPAT: OpenAICompletionsCompat = {
	supportsStore: false,
	supportsDeveloperRole: false,
	supportsReasoningEffort: false,
	maxTokensField: "max_tokens",
	supportsLongCacheRetention: false,
};

function model(id: string, name: string, reasoning: boolean, cost: Model<"openai-completions">["cost"]) {
	return {
		id,
		name,
		api: "openai-completions",
		baseUrl: "https://api.ant-ling.com/v1",
		provider: "ant-ling",
		reasoning,
		input: ["text"],
		cost,
		contextWindow: 262144,
		maxTokens: 65536,
		compat: reasoning ? { ...COMPAT, thinkingFormat: "ant-ling" } : COMPAT,
	} satisfies Model<"openai-completions">;
}

// Ling 3 takes DeepSeek-style thinking switches; reasoning is either off or high.
const LING_3_1_FLASH = {
	...model("Ling-3.1-flash", "Ling 3.1 Flash", true, { input: 0.3, output: 0.9, cacheRead: 0.06, cacheWrite: 0 }),
	contextWindow: 1000000,
	maxTokens: 32768,
	thinkingLevelMap: { off: "off", minimal: null, low: null, medium: null, high: "high", xhigh: null, max: null },
	compat: { ...COMPAT, thinkingFormat: "deepseek" },
} satisfies Model<"openai-completions">;

export default defineProvider({
	id: "ant-ling",
	models: () => [
		LING_3_1_FLASH,
		model("Ling-2.6-flash", "Ling 2.6 Flash", false, { input: 0.01, output: 0.02, cacheRead: 0, cacheWrite: 0 }),
		model("Ling-2.6-1T", "Ling 2.6 1T", false, { input: 0.06, output: 0.25, cacheRead: 0, cacheWrite: 0 }),
		model("Ring-2.6-1T", "Ring 2.6 1T", true, { input: 0.06, output: 0.25, cacheRead: 0, cacheWrite: 0 }),
	],
	compat: {
		"openai-completions": {
			supportsStore: false,
			supportsDeveloperRole: false,
			supportsReasoningEffort: false,
			maxTokensField: "max_tokens",
			thinkingFormat: "ant-ling",
			supportsStrictMode: true,
			supportsLongCacheRetention: false,
		},
	},
	finalize: (model) => {
		// Ring reasons by default. Only high/xhigh have documented explicit effort controls.
		if (model.reasoning && model.id !== LING_3_1_FLASH.id) {
			mergeThinking(model, { off: null, minimal: null, low: null, medium: null, high: "high", xhigh: "xhigh" });
		}
	},
});
