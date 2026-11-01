/**
 * Tools for models whose server rejects tool definitions (Ollama models without the `tools` capability):
 * the tools are described in the system prompt, and `<tool_call>{...}</tool_call>` blocks in the reply
 * become tool calls. Earlier calls and results are replayed to the model in the same text format.
 */

import {
	type Api,
	type AssistantMessage,
	type AssistantMessageEvent,
	type AssistantMessageEventStream,
	type Context,
	createAssistantMessageEventStream,
	getCurrentSystemPrompt,
	getCurrentTools,
	type JsonObject,
	type Message,
	type Model,
	type SimpleStreamOptions,
	type TextContent,
	type Tool,
	type ToolCall,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/compat";

const OPEN = "<tool_call>";
const CLOSE = "</tool_call>";

/** Stream a reply with tools described in the prompt instead of sent as definitions. */
export function streamWithPromptedTools<TApi extends Api>(
	model: Model<TApi>,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
): AssistantMessageEventStream {
	const tools = getCurrentTools(context.messages);
	if (tools.length === 0) return streamSimple(model, context, options);
	const prompted: Context = {
		systemPrompt: `${getCurrentSystemPrompt(context.messages)}\n\n${describeTools(tools)}`,
		messages: context.messages.flatMap(toPromptedMessages),
	};
	return parseToolCalls(streamSimple(model, prompted, options));
}

/** The system prompt section that teaches the call format and lists the tools. */
export function describeTools(tools: Tool[]): string {
	const list = tools
		.map(
			(tool) => `## ${tool.name}\n${tool.description}\nArguments (JSON Schema): ${JSON.stringify(tool.parameters)}`,
		)
		.join("\n\n");
	return `# Tools

To use a tool, write a block like this and stop writing; the result arrives in the next message:

${OPEN}
{"name": "tool_name", "arguments": {"argument": "value"}}
${CLOSE}

Write several blocks to call several tools. Results come back as <tool_result name="..."> blocks.
When no tool is needed, answer normally without a block.

${list}`;
}

// The model never saw native tool calls, so the transcript is replayed in the prompted text format.
function toPromptedMessages(message: Message): Message[] {
	switch (message.role) {
		case "system":
			// The current prompt and tools are rebuilt in the leading system prompt.
			return [];
		case "assistant": {
			const text = message.content
				.map((block) =>
					block.type === "text"
						? block.text
						: block.type === "toolCall"
							? `${OPEN}\n${JSON.stringify({ name: block.name, arguments: block.arguments })}\n${CLOSE}`
							: "",
				)
				.filter(Boolean)
				.join("\n");
			// An assistant turn that only thought has nothing to replay.
			return text ? [{ ...message, content: [{ type: "text", text }] }] : [];
		}
		case "toolResult": {
			const output = message.content
				.map((block) => (block.type === "text" ? block.text : "[image omitted: this model reads text only]"))
				.join("\n");
			const status = message.isError ? ' status="error"' : "";
			return [
				{
					role: "user",
					content: `<tool_result name="${message.toolName}"${status}>\n${output}\n</tool_result>`,
					timestamp: message.timestamp,
				},
			];
		}
		case "user":
			return [message];
	}
}

/** Re-emit a stream with `<tool_call>` blocks in its text turned into tool-call events. */
export function parseToolCalls(inner: AssistantMessageEventStream): AssistantMessageEventStream {
	const outer = createAssistantMessageEventStream();
	void forward(inner, outer).catch((error: unknown) => {
		// forward() handles the inner stream's own errors; this guards against bugs in the rewrite.
		const message = error instanceof Error ? error.message : String(error);
		outer.push({ type: "error", reason: "error", error: failedMessage(message) });
	});
	return outer;
}

async function forward(inner: AssistantMessageEventStream, outer: AssistantMessageEventStream): Promise<void> {
	let output: AssistantMessage | undefined;
	let text = "";
	let textIndex: number | undefined;
	let toolCalls = 0;
	// Inner thinking block index -> index in the rewritten content.
	const thinkingIndexes = new Map<number, number>();

	const emitText = (delta: string): void => {
		if (!output || delta === "") return;
		if (textIndex === undefined) {
			textIndex = output.content.length;
			output.content.push({ type: "text", text: "" });
			outer.push({ type: "text_start", contentIndex: textIndex, partial: output });
		}
		(output.content[textIndex] as TextContent).text += delta;
		outer.push({ type: "text_delta", contentIndex: textIndex, delta, partial: output });
	};
	const endText = (): void => {
		if (!output || textIndex === undefined) return;
		const block = output.content[textIndex] as TextContent;
		outer.push({ type: "text_end", contentIndex: textIndex, content: block.text, partial: output });
		textIndex = undefined;
	};
	const emitToolCall = (json: string): void => {
		if (!output) return;
		endText();
		const call = toToolCall(json, toolCalls++);
		const contentIndex = output.content.length;
		output.content.push(call);
		outer.push({ type: "toolcall_start", contentIndex, partial: output });
		outer.push({ type: "toolcall_delta", contentIndex, delta: JSON.stringify(call.arguments), partial: output });
		outer.push({ type: "toolcall_end", contentIndex, toolCall: call, partial: output });
	};
	// Emit text up to the next complete block; hold back a possible start of `<tool_call>`.
	const drain = (final: boolean): void => {
		while (true) {
			const open = text.indexOf(OPEN);
			if (open === -1) {
				// Whitespace before a block is dropped with it, so it waits until the next delta decides.
				const prefix = final ? 0 : partialPrefixLength(text, OPEN);
				const head = text.slice(0, text.length - prefix);
				const keep = final ? 0 : prefix + head.length - head.trimEnd().length;
				emitText(text.slice(0, text.length - keep));
				text = text.slice(text.length - keep);
				return;
			}
			emitText(text.slice(0, open).replace(/\s+$/, ""));
			const close = text.indexOf(CLOSE, open);
			if (close === -1) {
				if (!final) {
					text = text.slice(open);
					return;
				}
				// Small models often forget the closing tag at the end of a reply.
				emitToolCall(text.slice(open + OPEN.length));
				text = "";
				return;
			}
			emitToolCall(text.slice(open + OPEN.length, close));
			text = text.slice(close + CLOSE.length).replace(/^\s+/, "");
		}
	};

	for await (const event of inner) {
		if (event.type === "start") {
			output = { ...event.partial, content: [] };
			outer.push({ type: "start", partial: output });
		} else if (event.type === "text_delta") {
			text += event.delta;
			drain(false);
		} else if (event.type === "thinking_start" || event.type === "thinking_delta" || event.type === "thinking_end") {
			forwardThinking(event, output, thinkingIndexes, outer);
		} else if (event.type === "done") {
			drain(true);
			endText();
			const message: AssistantMessage = {
				...event.message,
				content: output?.content ?? [],
				stopReason: toolCalls > 0 ? "toolUse" : event.message.stopReason,
			};
			outer.push({ type: "done", reason: toolCalls > 0 ? "toolUse" : event.reason, message });
			return;
		} else if (event.type === "error") {
			outer.push(event);
			return;
		}
		// text_start/text_end and native tool-call events are replaced by the rewritten ones.
	}
}

function forwardThinking(
	event: Extract<AssistantMessageEvent, { type: "thinking_start" | "thinking_delta" | "thinking_end" }>,
	output: AssistantMessage | undefined,
	indexes: Map<number, number>,
	outer: AssistantMessageEventStream,
): void {
	if (!output) return;
	if (event.type === "thinking_start") {
		indexes.set(event.contentIndex, output.content.length);
		output.content.push({ type: "thinking", thinking: "" });
		outer.push({ type: "thinking_start", contentIndex: output.content.length - 1, partial: output });
		return;
	}
	const contentIndex = indexes.get(event.contentIndex);
	if (contentIndex === undefined) return;
	const block = output.content[contentIndex];
	if (block.type !== "thinking") return;
	if (event.type === "thinking_delta") {
		block.thinking += event.delta;
		outer.push({ type: "thinking_delta", contentIndex, delta: event.delta, partial: output });
	} else {
		outer.push({ type: "thinking_end", contentIndex, content: block.thinking, partial: output });
	}
}

/** Parse one block's JSON; invalid JSON becomes a call whose argument error the tool reports back. */
export function toToolCall(json: string, index: number): ToolCall {
	const id = `prompted_${Date.now().toString(36)}_${index}`;
	const source = json.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
	try {
		const parsed: unknown = JSON.parse(source);
		if (isObject(parsed) && typeof parsed.name === "string") {
			const args = isObject(parsed.arguments)
				? parsed.arguments
				: isObject(parsed.parameters)
					? parsed.parameters
					: {};
			return { type: "toolCall", id, name: parsed.name, arguments: args as JsonObject };
		}
	} catch {
		// Reported through argumentsError below.
	}
	const name = /"name"\s*:\s*"([^"]+)"/.exec(source)?.[1] ?? "unknown";
	return {
		type: "toolCall",
		id,
		name,
		arguments: {},
		argumentsError: `The ${OPEN} block is not valid JSON with "name" and "arguments": ${source.slice(0, 500)}`,
	};
}

/** How many trailing characters of text could begin `token`. */
function partialPrefixLength(text: string, token: string): number {
	for (let length = Math.min(token.length - 1, text.length); length > 0; length--) {
		if (text.endsWith(token.slice(0, length))) return length;
	}
	return 0;
}

function failedMessage(message: string): AssistantMessage {
	return {
		role: "assistant",
		content: [],
		api: "openai-completions",
		provider: "ollama",
		model: "",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "error",
		errorMessage: message,
		timestamp: Date.now(),
	};
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
