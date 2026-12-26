/**
 * The `subagent` tool: delegate a task to another agent that works on its own and returns one report.
 * Agents are child szmelc-code processes (general-purpose, Claude Code style `agents/*.md`, other profiles)
 * or other harnesses' CLIs (codex, gemini, opencode, ...) that profile.json `subagents.external`
 * enables. Its input matches Claude Code's Task tool, so hooks and rules for `Task` apply. The CLI
 * loads it as a built-in extension.
 */

import { spawn } from "node:child_process";
import { Type } from "typebox";
import { getActiveProfile, getAgentDir, isBunBinary } from "../../config.ts";
import type { ExtensionFactory, ExtensionToolContext } from "../../core/extensions/types.ts";
import { GENERAL_PURPOSE_AGENT, listSubagents, type SubagentDefinition } from "../../szmelc/subagents.ts";
import { stripAnsi } from "../../utils/ansi.ts";

const DEPTH_ENV = "SZMELC_SUBAGENT_DEPTH";
// A subagent may delegate once more; deeper chains are cut off to stop runaway recursion.
const MAX_DEPTH = 2;
// Agent reports end with their answer, so long outputs keep their tail.
const MAX_REPORT_CHARS = 40_000;

const SubagentParams = Type.Object({
	description: Type.String({ description: "A short (3-5 word) description of the task" }),
	prompt: Type.String({ description: "The complete, self-contained task for the agent" }),
	subagent_type: Type.Optional(Type.String({ description: `Agent name; default: ${GENERAL_PURPOSE_AGENT.name}` })),
});

export function createSubagentsExtension(): ExtensionFactory {
	return (pi) => {
		const depth = Number(process.env[DEPTH_ENV] ?? "0");
		if (depth >= MAX_DEPTH) return;

		// Agents listed here need no project trust; project agents are found again when the tool runs.
		const known = listSubagents(getAgentDir(), process.cwd(), false);
		pi.registerTool({
			name: "subagent",
			label: "Agent",
			description: `Delegate a task to another agent. It works on its own in the same directory, with a fresh context, and returns one final report. Use it for broad searches, independent subtasks, or a second opinion from another model or harness. Give it every detail it needs; it cannot see this conversation.

Agents:
${known.map((agent) => `- ${agent.name}: ${agent.description}`).join("\n")}
Project agents (.claude/agents, .szmelc/agents) are also available by name in trusted projects.`,
			promptSnippet: "Delegate a self-contained task to another agent or harness",
			parameters: SubagentParams,
			async execute(_toolCallId, params, signal, onUpdate, ctx) {
				const name = params.subagent_type?.trim() || GENERAL_PURPOSE_AGENT.name;
				const agents = listSubagents(getAgentDir(), ctx.cwd, ctx.isProjectTrusted());
				const agent = agents.find((candidate) => candidate.name === name);
				if (!agent) {
					throw new Error(
						`Unknown agent "${name}". Available: ${agents.map((candidate) => candidate.name).join(", ")}`,
					);
				}
				const progress = (toolCalls: number, last: string) =>
					onUpdate?.({
						content: [{ type: "text", text: `${agent.name}: ${toolCalls} tool call(s), last ${last}` }],
						details: { agent: agent.name, toolCalls },
					});
				const report =
					agent.kind === "external"
						? await runExternalAgent(agent, params.prompt, ctx, signal, depth)
						: await runSzmelcAgent(agent, params.prompt, ctx, signal, depth, progress);
				return {
					content: [{ type: "text", text: report.text }],
					details: { agent: agent.name, toolCalls: report.toolCalls },
				};
			},
		});
	};
}

interface AgentReport {
	text: string;
	toolCalls: number;
}

/** Run a child szmelc-code in JSON mode and return its last assistant message. */
function runSzmelcAgent(
	agent: SubagentDefinition,
	prompt: string,
	ctx: ExtensionToolContext,
	signal: AbortSignal | undefined,
	depth: number,
	progress: (toolCalls: number, last: string) => void,
): Promise<AgentReport> {
	// From source, execArgv carries the --import hook that loads the TypeScript workspace.
	const args = [...process.execArgv, ...(isBunBinary ? [] : [process.argv[1]])];
	args.push("--profile", agent.profile ?? getActiveProfile().name, "--mode", "json", "-p", "--no-session");
	// An agent in the same profile inherits the session's model, like Claude Code's "inherit".
	const model =
		agent.model ?? (agent.profile === undefined && ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined);
	if (model) args.push("--model", model);
	if (agent.tools) args.push("--tools", agent.tools.join(","));
	if (agent.systemPrompt) args.push("--append-system-prompt", agent.systemPrompt);
	args.push(prompt);

	let text = "";
	let toolCalls = 0;
	return runProcess(process.execPath, args, ctx.cwd, signal, depth, (line) => {
		let event: { type?: string; message?: { role?: string; content?: unknown }; toolName?: string };
		try {
			event = JSON.parse(line);
		} catch {
			return;
		}
		if (event.type === "tool_execution_start") {
			toolCalls++;
			progress(toolCalls, event.toolName ?? "tool");
		} else if (event.type === "message_end" && event.message?.role === "assistant") {
			const content = Array.isArray(event.message.content) ? event.message.content : [];
			const reply = content
				.filter(
					(block): block is { type: "text"; text: string } =>
						block?.type === "text" && typeof block.text === "string",
				)
				.map((block) => block.text)
				.join("\n")
				.trim();
			if (reply) text = reply;
		}
	}).then(({ stderr, code }) => {
		if (!text && code !== 0) throw new Error(`${agent.name} exited with code ${code}: ${tail(stderr, 2000)}`);
		return { text: text || "(the agent returned no text)", toolCalls };
	});
}

/** Run another harness's CLI with the task in place of `{prompt}` and return what it printed. */
async function runExternalAgent(
	agent: SubagentDefinition,
	prompt: string,
	ctx: ExtensionToolContext,
	signal: AbortSignal | undefined,
	depth: number,
): Promise<AgentReport> {
	const [command, ...rest] = (agent.command ?? []).map((part) => part.replaceAll("{prompt}", prompt));
	let stdout = "";
	const { stderr, code } = await runProcess(command, rest, ctx.cwd, signal, depth, (line) => {
		stdout += `${line}\n`;
	});
	const text = stripAnsi(stdout).trim();
	if (!text && code !== 0) throw new Error(`${agent.name} exited with code ${code}: ${tail(stderr, 2000)}`);
	return { text: text ? tail(text, MAX_REPORT_CHARS) : "(the agent printed nothing)", toolCalls: 0 };
}

function runProcess(
	command: string,
	args: string[],
	cwd: string,
	signal: AbortSignal | undefined,
	depth: number,
	onLine: (line: string) => void,
): Promise<{ stderr: string; code: number | null }> {
	return new Promise((resolveRun, rejectRun) => {
		const child = spawn(command, args, {
			cwd,
			env: { ...process.env, [DEPTH_ENV]: String(depth + 1) },
			// No stdin: CLIs that read a prompt from stdin would otherwise wait for it.
			stdio: ["ignore", "pipe", "pipe"],
		});
		let buffered = "";
		let stderr = "";
		const abort = () => child.kill("SIGTERM");
		signal?.addEventListener("abort", abort, { once: true });
		child.stdout.on("data", (chunk: Buffer) => {
			buffered += chunk.toString();
			const lines = buffered.split("\n");
			buffered = lines.pop() ?? "";
			for (const line of lines) onLine(line);
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr = tail(stderr + chunk.toString(), 20_000);
		});
		child.on("error", (error) => {
			signal?.removeEventListener("abort", abort);
			rejectRun(new Error(`Could not start ${command}: ${error.message}`));
		});
		child.on("close", (code) => {
			signal?.removeEventListener("abort", abort);
			if (buffered) onLine(buffered);
			if (signal?.aborted) rejectRun(new Error("The agent was aborted."));
			else resolveRun({ stderr, code });
		});
	});
}

function tail(text: string, length: number): string {
	return text.length > length ? `…${text.slice(-length)}` : text;
}

export default createSubagentsExtension();
