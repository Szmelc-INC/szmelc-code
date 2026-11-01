// Claude Code command hooks: selecting the hooks for an event, running them with JSON on stdin, and reading what they decide.
import { spawn } from "node:child_process";
import type { HookMatcher } from "./claude-settings.ts";

/** What the hooks of one event asked for, combined. */
export interface HookOutcome {
	/** Exit code 2, `decision: "block"` or a deny decision: why the action must not happen. */
	block?: string;
	/** PreToolUse permission decision (`permissionDecision`, or the older `decision: "approve"`). */
	decision?: "allow" | "deny" | "ask";
	decisionReason?: string;
	/** PreToolUse replacement for the tool input, in Claude Code's input shape. */
	updatedInput?: Record<string, unknown>;
	/** Text for the model: `additionalContext`, or plain stdout of UserPromptSubmit and SessionStart hooks. */
	context: string[];
	/** `systemMessage` texts for the user. */
	messages: string[];
	/** `continue: false`: stop the agent, with this reason. */
	stop?: string;
	/** Hooks that failed without blocking (other exit codes, timeouts). */
	errors: string[];
}

/** Where and how hooks run. */
export interface HookRunOptions {
	cwd: string;
	/** CLAUDE_PROJECT_DIR for the hook commands. */
	projectDir: string;
	/** Events whose plain stdout is context for the model, as in Claude Code. */
	stdoutIsContext?: boolean;
	signal?: AbortSignal;
}

const DEFAULT_TIMEOUT_SECONDS = 60;

/** The distinct hook commands of the matchers that match `value` (a tool name or an event source). */
export function selectHooks(
	matchers: HookMatcher[] | undefined,
	value: string | undefined,
): Array<{ command: string; timeout?: number }> {
	const selected = new Map<string, { command: string; timeout?: number }>();
	for (const matcher of matchers ?? []) {
		if (!matcherMatches(matcher.matcher, value)) continue;
		for (const hook of matcher.hooks) selected.set(hook.command, hook);
	}
	return [...selected.values()];
}

/** Claude Code matchers are case-sensitive regular expressions over the whole name; empty or `*` matches all. */
export function matcherMatches(matcher: string | undefined, value: string | undefined): boolean {
	if (matcher === undefined || matcher === "" || matcher === "*") return true;
	if (value === undefined) return false;
	try {
		return new RegExp(`^(?:${matcher})$`).test(value);
	} catch {
		return matcher === value;
	}
}

/** Run hooks in parallel with `input` as JSON on stdin and combine their outcomes. */
export async function runHooks(
	hooks: Array<{ command: string; timeout?: number }>,
	input: Record<string, unknown>,
	options: HookRunOptions,
): Promise<HookOutcome> {
	const outcome: HookOutcome = { context: [], messages: [], errors: [] };
	const results = await Promise.all(hooks.map((hook) => runCommand(hook, JSON.stringify(input), options)));
	for (const [index, result] of results.entries()) {
		applyResult(outcome, hooks[index].command, result, options.stdoutIsContext === true);
	}
	return outcome;
}

interface CommandResult {
	exitCode: number | null;
	stdout: string;
	stderr: string;
	timedOut: boolean;
	error?: string;
}

function runCommand(
	hook: { command: string; timeout?: number },
	stdin: string,
	options: HookRunOptions,
): Promise<CommandResult> {
	return new Promise((resolveResult) => {
		const child = spawn(hook.command, {
			cwd: options.cwd,
			shell: true,
			env: { ...process.env, CLAUDE_PROJECT_DIR: options.projectDir },
			stdio: ["pipe", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		let timedOut = false;
		const timer = setTimeout(
			() => {
				timedOut = true;
				child.kill("SIGTERM");
			},
			(hook.timeout ?? DEFAULT_TIMEOUT_SECONDS) * 1000,
		);
		const abort = () => child.kill("SIGTERM");
		options.signal?.addEventListener("abort", abort, { once: true });
		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString();
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString();
		});
		child.on("error", (error) => {
			clearTimeout(timer);
			resolveResult({ exitCode: null, stdout, stderr, timedOut, error: error.message });
		});
		child.on("close", (exitCode) => {
			clearTimeout(timer);
			options.signal?.removeEventListener("abort", abort);
			resolveResult({ exitCode, stdout, stderr, timedOut });
		});
		// A hook that exits without reading stdin closes the pipe early; that is not an error.
		child.stdin.on("error", () => {});
		child.stdin.end(stdin);
	});
}

function applyResult(outcome: HookOutcome, command: string, result: CommandResult, stdoutIsContext: boolean): void {
	if (result.timedOut || result.error !== undefined) {
		outcome.errors.push(`${command}: ${result.timedOut ? "timed out" : result.error}`);
		return;
	}
	if (result.exitCode === 2) {
		// Claude Code's blocking exit code: stderr explains why.
		outcome.block = joinReasons(outcome.block, result.stderr.trim() || `blocked by hook ${command}`);
		return;
	}
	if (result.exitCode !== 0) {
		outcome.errors.push(
			`${command}: exit code ${result.exitCode}${result.stderr.trim() ? `: ${result.stderr.trim()}` : ""}`,
		);
		return;
	}
	const stdout = result.stdout.trim();
	const json = stdout.startsWith("{") ? parseJson(stdout) : undefined;
	if (!json) {
		if (stdout && stdoutIsContext) outcome.context.push(stdout);
		return;
	}
	applyJson(outcome, json);
}

function applyJson(outcome: HookOutcome, json: Record<string, unknown>): void {
	const reason = typeof json.reason === "string" ? json.reason : undefined;
	if (json.continue === false) {
		outcome.stop = typeof json.stopReason === "string" ? json.stopReason : (reason ?? "stopped by a hook");
	}
	if (typeof json.systemMessage === "string") outcome.messages.push(json.systemMessage);
	if (json.decision === "block") outcome.block = joinReasons(outcome.block, reason ?? "blocked by a hook");
	if (json.decision === "approve") outcome.decision ??= "allow";
	const specific = json.hookSpecificOutput;
	if (typeof specific !== "object" || specific === null || Array.isArray(specific)) return;
	const fields = specific as Record<string, unknown>;
	if (typeof fields.additionalContext === "string") outcome.context.push(fields.additionalContext);
	const decision = fields.permissionDecision;
	if (decision === "allow" || decision === "deny" || decision === "ask") {
		// The strictest answer wins when several hooks decide.
		const rank = { allow: 0, ask: 1, deny: 2 };
		if (outcome.decision === undefined || rank[decision] > rank[outcome.decision]) {
			outcome.decision = decision;
			outcome.decisionReason =
				typeof fields.permissionDecisionReason === "string" ? fields.permissionDecisionReason : undefined;
		}
	}
	if (typeof fields.updatedInput === "object" && fields.updatedInput !== null && !Array.isArray(fields.updatedInput)) {
		outcome.updatedInput = fields.updatedInput as Record<string, unknown>;
	}
}

function parseJson(text: string): Record<string, unknown> | undefined {
	try {
		const value: unknown = JSON.parse(text);
		return typeof value === "object" && value !== null && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: undefined;
	} catch {
		return undefined;
	}
}

function joinReasons(current: string | undefined, next: string): string {
	return current ? `${current}\n${next}` : next;
}
