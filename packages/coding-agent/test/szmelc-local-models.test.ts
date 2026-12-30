import {
	type AssistantMessage,
	type AssistantMessageEvent,
	createAssistantMessageEventStream,
} from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	configuredOllamaHost,
	ollamaContextWindow,
	ollamaServerUrl,
	toOllamaModel,
} from "../src/extensions/local-models/ollama.ts";
import {
	createLocalProvider,
	normalizeServerUrl,
	SZMELC_ROUTER,
	toLocalModel,
	WRAPI,
} from "../src/extensions/local-models/openai-local.ts";
import { describeTools, parseToolCalls, toToolCall } from "../src/extensions/local-models/prompted-tools.ts";

function message(content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"]): AssistantMessage {
	return {
		role: "assistant",
		content,
		api: "openai-completions",
		provider: "ollama",
		model: "bielik",
		usage: {
			input: 1,
			output: 2,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 3,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason,
		timestamp: 0,
	};
}

async function rewrite(deltas: string[]): Promise<{ events: AssistantMessageEvent[]; result: AssistantMessage }> {
	const inner = createAssistantMessageEventStream();
	const outer = parseToolCalls(inner);
	const partial = message([], "pending");
	inner.push({ type: "start", partial });
	inner.push({ type: "text_start", contentIndex: 0, partial });
	for (const delta of deltas) inner.push({ type: "text_delta", contentIndex: 0, delta, partial });
	inner.push({ type: "text_end", contentIndex: 0, content: deltas.join(""), partial });
	inner.push({ type: "done", reason: "stop", message: message([{ type: "text", text: deltas.join("") }], "stop") });
	const events: AssistantMessageEvent[] = [];
	for await (const event of outer) events.push(event);
	return { events, result: await outer.result() };
}

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("prompted tool calls", () => {
	it("turns <tool_call> blocks split across deltas into tool calls and keeps the text around them", async () => {
		const { events, result } = await rewrite([
			"Let me look.\n<tool",
			'_call>\n{"name": "read", "arg',
			'uments": {"path": "a.ts"}}\n</tool_call>\n<tool_call>{"name":"bash","arguments":{"command":"ls"}}',
		]);
		expect(result.stopReason).toBe("toolUse");
		expect(result.usage.totalTokens).toBe(3);
		expect(result.content).toEqual([
			{ type: "text", text: "Let me look." },
			expect.objectContaining({ type: "toolCall", name: "read", arguments: { path: "a.ts" } }),
			// The closing tag of the last block is missing, as small models often do.
			expect.objectContaining({ type: "toolCall", name: "bash", arguments: { command: "ls" } }),
		]);
		expect(events.filter((event) => event.type === "toolcall_end")).toHaveLength(2);
		expect(events.map((event) => event.type).join(" ")).not.toContain("<tool");
	});

	it("leaves plain answers alone", async () => {
		const { result } = await rewrite(["2 + 2 ", "= 4. Use <b>bold</b>"]);
		expect(result.stopReason).toBe("stop");
		expect(result.content).toEqual([{ type: "text", text: "2 + 2 = 4. Use <b>bold</b>" }]);
	});

	it("reports invalid JSON as an argument error the tool returns to the model", () => {
		expect(toToolCall('{"name": "read", "arguments": {path: x}}', 0)).toMatchObject({
			name: "read",
			arguments: {},
			argumentsError: expect.stringContaining("not valid JSON"),
		});
		expect(toToolCall('```json\n{"name": "ls", "parameters": {"path": "."}}\n```', 1)).toMatchObject({
			name: "ls",
			arguments: { path: "." },
		});
	});

	it("describes every tool with its schema", () => {
		const text = describeTools([
			{
				name: "read",
				description: "Read a file",
				parameters: { type: "object", properties: { path: { type: "string" } } },
			},
		]);
		expect(text).toContain("## read\nRead a file");
		expect(text).toContain('"path":{"type":"string"}');
		expect(text).toContain("<tool_call>");
	});
});

describe("wrapi backend", () => {
	it("lists drivers, auto, pool and chain models, all without native tool calling", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({
				ok: true,
				status: 200,
				json: async () => ({
					data: [{ id: "google-ai" }, { id: "chatgpt" }, { id: "auto" }, { id: "pool" }, { id: "chain/council" }],
				}),
			})),
		);
		const infos = await WRAPI.list("http://127.0.0.1:8787", AbortSignal.timeout(1000));
		expect(infos.map((info) => info.id)).toEqual(["google-ai", "chatgpt", "auto", "pool", "chain/council"]);
		expect(infos.every((info) => info.tools === false)).toBe(true);
		const model = toLocalModel(WRAPI, infos[0], "http://127.0.0.1:8787");
		expect(model).toMatchObject({
			id: "google-ai",
			provider: "wrapi",
			baseUrl: "http://127.0.0.1:8787/v1",
			contextWindow: 32768,
		});
	});

	it("registers as the wrapi provider and normalizes its address", () => {
		const controller = createLocalProvider(WRAPI, vi.fn() as never);
		controller.setCatalog([{ id: "auto", tools: false }], "http://127.0.0.1:8787");
		expect(controller.provider.id).toBe("wrapi");
		expect(controller.provider.getModels()).toHaveLength(1);
		expect(WRAPI.defaultUrl).toBe("http://127.0.0.1:8787");
		expect(WRAPI.urlEnv).toBe("WRAPI_BASE_URL");
		expect(normalizeServerUrl("http://127.0.0.1:8787/v1/")).toBe("http://127.0.0.1:8787");
	});

	it("lists szmelc-router's route aliases and WRAPI's web chats inside it", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({
				ok: true,
				json: async () => ({
					data: [
						{ id: "auto", owned_by: "szmelc-router" },
						{ id: "agent", owned_by: "szmelc-router/agentic" },
						{ id: "groq/llama-3.1-8b-instant", owned_by: "groq" },
					],
				}),
			})),
		);
		const infos = await SZMELC_ROUTER.list("http://127.0.0.1:8788", AbortSignal.timeout(1000));
		expect(infos.map((info) => info.id)).toEqual(["auto", "agent", "wrapi/auto", "wrapi/pool"]);
		expect(infos.filter((info) => info.tools === false).map((info) => info.id)).toEqual(["wrapi/auto", "wrapi/pool"]);
		expect(SZMELC_ROUTER.defaultUrl).toBe("http://127.0.0.1:8788");
		expect(SZMELC_ROUTER.urlEnv).toBe("SZMELC_ROUTER_URL");
		expect(toLocalModel(SZMELC_ROUTER, infos[0], "http://127.0.0.1:8788")).toMatchObject({
			provider: "szmelc-router",
			baseUrl: "http://127.0.0.1:8788/v1",
		});
	});
});

describe("ollama", () => {
	it("reads OLLAMA_HOST the way Ollama does", () => {
		expect(ollamaServerUrl(undefined)).toBe("http://127.0.0.1:11434");
		expect(ollamaServerUrl("0.0.0.0")).toBe("http://127.0.0.1:11434");
		expect(ollamaServerUrl("0.0.0.0:9999")).toBe("http://127.0.0.1:9999");
		expect(ollamaServerUrl("https://ollama.example.com")).toBe("https://ollama.example.com");
	});

	it("prefers the loaded context, then the last seen one, then a cautious estimate", () => {
		const tag = { name: "qwen3.8:27b", details: { context_length: 262144 } };
		expect(ollamaContextWindow(tag, { name: tag.name, context_length: 131072 })).toBe(131072);
		expect(ollamaContextWindow(tag, undefined, 65536)).toBe(65536);
		expect(ollamaContextWindow(tag, undefined)).toBe(32768);
		vi.stubEnv("OLLAMA_CONTEXT_LENGTH", "100000");
		expect(ollamaContextWindow(tag, undefined)).toBe(100000);
		expect(ollamaContextWindow({ name: "bielik", details: { context_length: 8192 } }, undefined)).toBe(8192);
	});

	it("estimates from the context setting below OLLAMA_CONTEXT_LENGTH", () => {
		const tag = { name: "qwen3.8:27b", details: { context_length: 262144 } };
		expect(ollamaContextWindow(tag, undefined, undefined, 65536)).toBe(65536);
		expect(ollamaContextWindow(tag, undefined, 16384, 65536)).toBe(16384);
		vi.stubEnv("OLLAMA_CONTEXT_LENGTH", "100000");
		expect(ollamaContextWindow(tag, undefined, undefined, 65536)).toBe(100000);
	});

	it("takes the server address from OLLAMA_HOST, then the setting", () => {
		vi.stubEnv("OLLAMA_HOST", "");
		expect(configuredOllamaHost({ ollamaHost: "http://gpu-box:11434" })).toBe("http://gpu-box:11434");
		vi.stubEnv("OLLAMA_HOST", "other:11434");
		expect(configuredOllamaHost({ ollamaHost: "http://gpu-box:11434" })).toBe("other:11434");
	});

	it("maps capabilities to reasoning, images and thinking levels", () => {
		const model = toOllamaModel(
			{ name: "qwen3.5:4b", capabilities: ["completion", "vision", "tools", "thinking"] },
			"http://127.0.0.1:11434",
			32768,
		);
		expect(model).toMatchObject({
			provider: "ollama",
			baseUrl: "http://127.0.0.1:11434/v1",
			reasoning: true,
			input: ["text", "image"],
			maxTokens: 16384,
			thinkingLevelMap: { off: "none", high: "high" },
		});
		expect(toOllamaModel({ name: "bielik", capabilities: ["completion"] }, "http://h", 8192).reasoning).toBe(false);
	});
});
