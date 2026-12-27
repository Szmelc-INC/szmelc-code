/**
 * Claude Code permissions and hooks for profiles that configure them: the `compat.claudeSettings`
 * files (the cc profile reads ~/.claude/settings.json and the project's .claude/settings*.json) and
 * the `permissions` and `hooks` of profile.json. Rules use Claude Code's syntax (`Bash(npm test:*)`,
 * `Edit(src/**)`, `mcp__server`), modes are default, acceptEdits, plan and bypassPermissions, and
 * command hooks run for PreToolUse, PostToolUse, UserPromptSubmit, SessionStart, Stop, PreCompact,
 * SessionEnd and Notification. Without such settings the extension does nothing. The CLI loads it
 * as a built-in extension.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "../../config.ts";
import type { ExtensionContext, ExtensionFactory, ToolCallEventResult } from "../../core/extensions/types.ts";
import { findGitPaths } from "../../core/footer-data-provider.ts";
import { type HookOutcome, runHooks, selectHooks } from "../../szmelc/claude-hooks.ts";
import {
	type ClaudeSettings,
	PERMISSION_MODES,
	type PermissionMode,
	type PermissionRule,
	readClaudeSettings,
} from "../../szmelc/claude-settings.ts";
import {
	type ClaudeToolCall,
	FILE_EDIT_TOOLS,
	fromClaudeToolInput,
	toClaudeToolCall,
} from "../../szmelc/claude-tools.ts";
import { decidePermission, type PermissionDecision, suggestRule } from "../../szmelc/permission-rules.ts";

const PERMISSION_MODE_ENV = "SZMELC_PERMISSION_MODE";
const SAVED_RULES_FILE = "permissions.local.json";
// A Stop hook may keep the agent going; this many continuations in a row end the loop anyway.
const MAX_STOP_CONTINUATIONS = 5;

export function createClaudeCodeExtension(): ExtensionFactory {
	return (pi) => {
		pi.registerFlag("permission-mode", {
			type: "string",
			description: "Permission mode: default, acceptEdits, plan or bypassPermissions",
		});

		let settings: ClaudeSettings | undefined;
		let mode: PermissionMode = "default";
		const sessionRules: PermissionRule[] = [];
		let startContext: string[] = [];
		let stopContinuations = 0;

		const hookInput = (ctx: ExtensionContext, event: string, fields: Record<string, unknown>) => ({
			session_id: ctx.sessionManager.getSessionId(),
			transcript_path: ctx.sessionManager.getSessionFile() ?? "",
			cwd: ctx.cwd,
			hook_event_name: event,
			permission_mode: mode,
			...fields,
		});

		const run = async (
			ctx: ExtensionContext,
			event: string,
			matchValue: string | undefined,
			fields: Record<string, unknown>,
			stdoutIsContext = false,
		): Promise<HookOutcome | undefined> => {
			const hooks = selectHooks(settings?.hooks[event], matchValue);
			if (hooks.length === 0) return undefined;
			const outcome = await runHooks(hooks, hookInput(ctx, event, fields), {
				cwd: ctx.cwd,
				projectDir: findGitPaths(ctx.cwd)?.repoDir ?? ctx.cwd,
				stdoutIsContext,
				signal: ctx.signal,
			});
			for (const message of outcome.messages) ctx.ui.notify(message, "info");
			for (const error of outcome.errors) ctx.ui.notify(`${event} hook failed: ${error}`, "warning");
			if (outcome.stop) {
				ctx.ui.notify(`${event} hook stopped the agent: ${outcome.stop}`, "warning");
				ctx.abort();
			}
			return outcome;
		};

		const setMode = (next: PermissionMode, ctx: ExtensionContext) => {
			mode = next;
			ctx.ui.setStatus("permissions", settings?.hasPermissions && mode !== "default" ? `mode: ${mode}` : undefined);
		};

		const askUser = async (
			call: ClaudeToolCall,
			decision: PermissionDecision,
			ctx: ExtensionContext,
		): Promise<ToolCallEventResult | undefined> => {
			if (!ctx.hasUI) {
				return {
					block: true,
					reason: `Permission required (${decision.reason}). Allow it with the permissions.allow rule "${suggestRule(call, ctx.cwd)}", or run with --permission-mode bypassPermissions.`,
				};
			}
			await run(ctx, "Notification", undefined, {
				message: `szmelc-code needs your permission to use ${call.name}`,
			});
			const rule = suggestRule(call, ctx.cwd);
			const editTool = FILE_EDIT_TOOLS.has(call.name);
			const options = [
				"Yes",
				editTool ? "Yes, and accept all edits this session" : `Yes, and don't ask again this session for ${rule}`,
				`Yes, and always allow ${rule} in this project`,
				"No, tell the model what to do instead",
			];
			const choice = await ctx.ui.select(`Allow ${describeCall(call)}?`, options);
			if (choice === options[0]) return undefined;
			if (choice === options[1]) {
				if (editTool) setMode("acceptEdits", ctx);
				else sessionRules.push({ rule, baseDir: ctx.cwd, source: "this session" });
				return undefined;
			}
			if (choice === options[2]) {
				saveRule(rule, ctx.cwd);
				sessionRules.push({ rule, baseDir: ctx.cwd, source: SAVED_RULES_FILE });
				return undefined;
			}
			const instructions =
				choice === options[3] ? await ctx.ui.input("What should the model do instead?") : undefined;
			return {
				block: true,
				terminate: true,
				reason: `The user rejected this ${call.name} call; nothing was run or changed.${instructions ? ` The user says: ${instructions}` : " Stop and wait for the user's instructions."}`,
			};
		};

		pi.on("session_start", async (event, ctx) => {
			settings = readClaudeSettings(getAgentDir(), ctx.cwd, ctx.isProjectTrusted());
			sessionRules.length = 0;
			sessionRules.push(...loadSavedRules(ctx.cwd));
			const requested = pi.getFlag("permission-mode") ?? process.env[PERMISSION_MODE_ENV];
			setMode(isMode(requested) ? requested : (settings.defaultMode ?? "default"), ctx);
			for (const warning of settings.warnings) ctx.ui.notify(`Claude Code settings: ${warning}`, "warning");
			const source = { startup: "startup", reload: "startup", new: "clear", resume: "resume", fork: "resume" }[
				event.reason
			];
			const outcome = await run(ctx, "SessionStart", source, { source }, true);
			startContext = outcome?.context ?? [];
		});

		// SessionStart output is context for the model, delivered with the first prompt.
		pi.on("before_agent_start", () => {
			if (startContext.length === 0) return;
			const content = startContext.join("\n\n");
			startContext = [];
			return { message: { customType: "session-start-hook", content, display: false } };
		});

		pi.on("input", async (event, ctx) => {
			stopContinuations = 0;
			const outcome = await run(ctx, "UserPromptSubmit", undefined, { prompt: event.text }, true);
			if (!outcome) return { action: "continue" };
			if (outcome.block) {
				ctx.ui.notify(`Prompt blocked by a UserPromptSubmit hook: ${outcome.block}`, "warning");
				return { action: "handled" };
			}
			if (outcome.context.length === 0) return { action: "continue" };
			return {
				action: "transform",
				text: `${event.text}\n\n<user-prompt-submit-hook>\n${outcome.context.join("\n\n")}\n</user-prompt-submit-hook>`,
				images: event.images,
			};
		});

		pi.on("tool_call", async (event, ctx) => {
			if (!settings) return;
			let call = toClaudeToolCall(event.toolName, event.input);
			const outcome = await run(ctx, "PreToolUse", call.name, { tool_name: call.name, tool_input: call.input });
			if (outcome?.block) return { block: true, reason: outcome.block };
			if (outcome?.decision === "deny") {
				return { block: true, reason: outcome.decisionReason ?? "denied by a PreToolUse hook" };
			}
			if (outcome?.updatedInput) {
				// Handlers change arguments by mutating the event's input in place.
				const updated = fromClaudeToolInput(event.toolName, event.input, outcome.updatedInput);
				for (const key of Object.keys(event.input)) delete (event.input as Record<string, unknown>)[key];
				Object.assign(event.input, updated);
				call = toClaudeToolCall(event.toolName, event.input);
			}
			if (!settings.hasPermissions || outcome?.decision === "allow") return;
			const decision: PermissionDecision =
				outcome?.decision === "ask"
					? { kind: "ask", reason: outcome.decisionReason ?? "a PreToolUse hook asks" }
					: decidePermission(call, {
							cwd: ctx.cwd,
							mode,
							allow: [...settings.allow, ...sessionRules],
							ask: settings.ask,
							deny: settings.deny,
							additionalDirectories: settings.additionalDirectories,
						});
			if (decision.kind === "allow") return;
			if (decision.kind === "deny") return { block: true, reason: `Permission denied: ${decision.reason}.` };
			return askUser(call, decision, ctx);
		});

		pi.on("tool_result", async (event, ctx) => {
			if (!settings?.hooks.PostToolUse?.length) return;
			const call = toClaudeToolCall(event.toolName, event.input);
			const text = event.content.map((block) => (block.type === "text" ? block.text : "[image]")).join("\n");
			const outcome = await run(ctx, "PostToolUse", call.name, {
				tool_name: call.name,
				tool_input: call.input,
				tool_response: { content: text, is_error: event.isError },
			});
			const feedback = [outcome?.block, ...(outcome?.context ?? [])].filter((entry): entry is string => !!entry);
			if (feedback.length === 0) return;
			// The tool already ran; Claude Code shows the hook's feedback to the model with the result.
			return {
				content: [
					...event.content,
					{ type: "text", text: `\n\nPostToolUse hook feedback:\n${feedback.join("\n")}` },
				],
				structuredContent: event.structuredContent,
			};
		});

		pi.on("agent_before_settle", async (event, ctx) => {
			const outcome = await run(ctx, "Stop", undefined, { stop_hook_active: stopContinuations > 0 });
			if (!outcome?.block || stopContinuations >= MAX_STOP_CONTINUATIONS) {
				stopContinuations = 0;
				return;
			}
			stopContinuations++;
			return {
				entries: [
					...event.entries,
					{
						type: "custom_message",
						customType: "stop-hook",
						content: `Stop hook: ${outcome.block}`,
						display: true,
					},
				],
				continue: true,
			};
		});

		pi.on("session_before_compact", async (event, ctx) => {
			const trigger = event.reason === "manual" ? "manual" : "auto";
			await run(ctx, "PreCompact", trigger, { trigger, custom_instructions: event.customInstructions ?? "" });
		});

		pi.on("session_shutdown", async (event, ctx) => {
			const reason = { quit: "prompt_input_exit", new: "clear", resume: "other", fork: "other", reload: "other" }[
				event.reason
			];
			await run(ctx, "SessionEnd", undefined, { reason });
		});

		pi.registerCommand("permissions", {
			description: "Show permission rules, or set the mode: /permissions default|acceptEdits|plan|bypassPermissions",
			getArgumentCompletions: (prefix) =>
				PERMISSION_MODES.filter((value) => value.startsWith(prefix.trim())).map((value) => ({
					value,
					label: value,
				})),
			handler: async (args, ctx) => {
				const requested = args.trim();
				if (requested) {
					if (!isMode(requested)) {
						ctx.ui.notify(`Unknown mode "${requested}". Use ${PERMISSION_MODES.join(", ")}.`, "error");
						return;
					}
					setMode(requested, ctx);
					ctx.ui.notify(`Permission mode: ${requested}`, "info");
					return;
				}
				const lines = [
					`Mode: ${mode}${settings?.hasPermissions ? "" : " (no permission settings: every tool runs)"}`,
					...formatRules("allow", [...(settings?.allow ?? []), ...sessionRules]),
					...formatRules("ask", settings?.ask ?? []),
					...formatRules("deny", settings?.deny ?? []),
				];
				ctx.ui.notify(lines.join("\n"), "info");
			},
		});

		pi.registerCommand("hooks", {
			description: "List the Claude Code hooks this profile runs",
			handler: async (_args, ctx) => {
				const lines = Object.entries(settings?.hooks ?? {}).flatMap(([event, matchers]) =>
					matchers.flatMap((matcher) =>
						matcher.hooks.map(
							(hook) => `${event}${matcher.matcher ? ` [${matcher.matcher}]` : ""}: ${hook.command}`,
						),
					),
				);
				ctx.ui.notify(lines.length > 0 ? lines.join("\n") : "No hooks configured.", "info");
			},
		});
	};
}

function isMode(value: unknown): value is PermissionMode {
	return typeof value === "string" && (PERMISSION_MODES as readonly string[]).includes(value);
}

function describeCall(call: ClaudeToolCall): string {
	if (call.name === "Bash" && typeof call.input.command === "string")
		return `Bash: ${truncate(call.input.command, 300)}`;
	const path = call.input.file_path ?? call.input.path;
	if (typeof path === "string") return `${call.name} ${path}`;
	return `${call.name} ${truncate(JSON.stringify(call.input), 200)}`;
}

function truncate(text: string, length: number): string {
	return text.length > length ? `${text.slice(0, length)}…` : text;
}

function formatRules(kind: string, rules: PermissionRule[]): string[] {
	return rules.map((rule) => `${kind}: ${rule.rule}  (${rule.source})`);
}

// "Always allow" decisions belong to the profile, per project directory, never to another harness's files.
function savedRulesPath(): string {
	return join(getAgentDir(), SAVED_RULES_FILE);
}

function readSavedRules(): Record<string, { allow?: string[] }> {
	try {
		const data: unknown = JSON.parse(readFileSync(savedRulesPath(), "utf-8"));
		const projects =
			typeof data === "object" && data !== null ? (data as { projects?: unknown }).projects : undefined;
		return typeof projects === "object" && projects !== null
			? (projects as Record<string, { allow?: string[] }>)
			: {};
	} catch {
		return {};
	}
}

function loadSavedRules(cwd: string): PermissionRule[] {
	const allow = readSavedRules()[cwd]?.allow ?? [];
	return allow
		.filter((rule) => typeof rule === "string")
		.map((rule) => ({ rule, baseDir: cwd, source: SAVED_RULES_FILE }));
}

function saveRule(rule: string, cwd: string): void {
	const projects = readSavedRules();
	const allow = projects[cwd]?.allow ?? [];
	if (!allow.includes(rule)) allow.push(rule);
	projects[cwd] = { ...projects[cwd], allow };
	const path = savedRulesPath();
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify({ projects }, null, "\t")}\n`);
}

export default createClaudeCodeExtension();
