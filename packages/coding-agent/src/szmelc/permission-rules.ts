// Claude Code permission rules: `Tool` and `Tool(content)` matching, and what a permission mode decides without a rule.
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { minimatch } from "minimatch";
import type { PermissionMode, PermissionRule } from "./claude-settings.ts";
import { type ClaudeToolCall, claudeToolPaths, FILE_EDIT_TOOLS, READ_ONLY_TOOLS } from "./claude-tools.ts";

/** What happens to a tool call. */
export interface PermissionDecision {
	kind: "allow" | "ask" | "deny";
	reason: string;
	/** The rule that decided, when one did. */
	rule?: string;
}

/** The rules and mode a decision uses. */
export interface PermissionContext {
	cwd: string;
	mode: PermissionMode;
	allow: PermissionRule[];
	ask: PermissionRule[];
	deny: PermissionRule[];
	/** Directories besides cwd where acceptEdits allows edits. */
	additionalDirectories: string[];
}

/** Decide a call the way Claude Code does: deny rules, then ask, then allow, then the mode. */
export function decidePermission(call: ClaudeToolCall, context: PermissionContext): PermissionDecision {
	const deny = findRule(call, context.deny, context.cwd, "any");
	if (deny) return { kind: "deny", rule: deny.rule, reason: `denied by the permission rule ${deny.rule}` };
	if (context.mode === "bypassPermissions") return { kind: "allow", reason: "bypassPermissions mode" };
	const ask = findRule(call, context.ask, context.cwd, "any");
	if (ask) return { kind: "ask", rule: ask.rule, reason: `the permission rule ${ask.rule} asks` };
	const allow = findRule(call, context.allow, context.cwd, "all");
	if (allow) return { kind: "allow", rule: allow.rule, reason: `allowed by ${allow.rule}` };
	return decideByMode(call, context);
}

function decideByMode(call: ClaudeToolCall, context: PermissionContext): PermissionDecision {
	if (READ_ONLY_TOOLS.has(call.name)) return { kind: "allow", reason: "read-only tool" };
	if (context.mode === "plan") {
		return { kind: "deny", reason: "plan mode allows only read-only tools; present the plan instead" };
	}
	if (context.mode === "acceptEdits" && FILE_EDIT_TOOLS.has(call.name)) {
		const roots = [context.cwd, ...context.additionalDirectories.map((dir) => resolve(context.cwd, expandHome(dir)))];
		const paths = claudeToolPaths(call).map((path) => resolve(context.cwd, expandHome(path)));
		if (paths.length > 0 && paths.every((path) => roots.some((root) => isInside(root, path)))) {
			return { kind: "allow", reason: "acceptEdits mode" };
		}
	}
	return { kind: "ask", reason: "no rule allows it" };
}

/** A rule split into its tool and optional content: `Bash(npm test:*)` -> Bash, `npm test:*`. */
export function parseRule(rule: string): { tool: string; content?: string } {
	const match = /^([^()]+)\((.*)\)$/s.exec(rule.trim());
	return match ? { tool: match[1].trim(), content: match[2] } : { tool: rule.trim() };
}

/**
 * The first rule that matches. For a shell command with several parts (`a && b | c`), "any" needs
 * one part to match (deny, ask) and "all" needs every part to match some rule (allow).
 */
function findRule(
	call: ClaudeToolCall,
	rules: PermissionRule[],
	cwd: string,
	quantifier: "any" | "all",
): PermissionRule | undefined {
	if (call.name !== "Bash" || typeof call.input.command !== "string") {
		return rules.find((rule) => matchesRule(parseRule(rule.rule), call, rule.baseDir, cwd));
	}
	const bashRules = rules.filter((rule) => parseRule(rule.rule).tool === "Bash");
	const wholeTool = bashRules.find((rule) => parseRule(rule.rule).content === undefined);
	if (wholeTool) return wholeTool;
	const parts = splitShellCommand(call.input.command);
	const ruleFor = (part: string) => bashRules.find((rule) => matchesCommand(parseRule(rule.rule).content ?? "", part));
	if (quantifier === "any") {
		for (const part of parts) {
			const rule = ruleFor(part);
			if (rule) return rule;
		}
		return undefined;
	}
	let first: PermissionRule | undefined;
	for (const part of parts) {
		const rule = ruleFor(part);
		if (!rule) return undefined;
		first ??= rule;
	}
	return first;
}

function matchesRule(
	rule: { tool: string; content?: string },
	call: ClaudeToolCall,
	baseDir: string,
	cwd: string,
): boolean {
	if (!matchesToolName(rule.tool, call.name)) return false;
	if (rule.content === undefined || rule.content === "" || rule.content === "*") return true;
	if (
		rule.tool === "Read" ||
		rule.tool === "Edit" ||
		READ_ONLY_TOOLS.has(rule.tool) ||
		FILE_EDIT_TOOLS.has(rule.tool)
	) {
		const pattern = resolvePattern(rule.content, baseDir, cwd);
		// Read rules also cover searches without a path, which search the working directory.
		const paths = claudeToolPaths(call);
		return (paths.length > 0 ? paths : [cwd]).some((path) => matchesPath(resolve(cwd, expandHome(path)), pattern));
	}
	if (rule.tool === "WebFetch" && rule.content.startsWith("domain:") && typeof call.input.url === "string") {
		const domain = rule.content.slice("domain:".length).toLowerCase();
		const host = URL.canParse(call.input.url) ? new URL(call.input.url).hostname.toLowerCase() : "";
		return host === domain || host.endsWith(`.${domain}`);
	}
	return false;
}

function matchesToolName(ruleTool: string, toolName: string): boolean {
	if (ruleTool === toolName) return true;
	// `Edit` covers every tool that changes files, `Read` every tool that reads them.
	if (ruleTool === "Edit") return FILE_EDIT_TOOLS.has(toolName);
	if (ruleTool === "Read") return READ_ONLY_TOOLS.has(toolName);
	// `mcp__server` and `mcp__server__*` cover all of a server's tools.
	if (ruleTool.startsWith("mcp__")) {
		const server = ruleTool.replace(/__\*$/, "");
		return server.split("__").length === 2 && toolName.startsWith(`${server}__`);
	}
	return false;
}

/** `npm test:*` matches `npm test` and `npm test --watch`; `*` elsewhere matches anything; otherwise exact. */
export function matchesCommand(content: string, command: string): boolean {
	const trimmed = command.trim();
	if (content.endsWith(":*")) {
		const prefix = content.slice(0, -2).trim();
		return trimmed === prefix || trimmed.startsWith(`${prefix} `);
	}
	if (content.includes("*")) {
		const pattern = content.split("*").map(escapeRegExp).join(".*");
		return new RegExp(`^${pattern}$`, "s").test(trimmed);
	}
	return trimmed === content.trim();
}

/** Split a shell command into the commands its operators chain (`&&`, `||`, `;`, `|`, `&`, newlines). */
export function splitShellCommand(command: string): string[] {
	const parts: string[] = [];
	let current = "";
	let quote: string | undefined;
	for (let index = 0; index < command.length; index++) {
		const char = command[index];
		if (quote) {
			current += char;
			if (char === quote) quote = undefined;
			else if (char === "\\" && quote === '"') current += command[++index] ?? "";
			continue;
		}
		if (char === "'" || char === '"') {
			quote = char;
			current += char;
		} else if (char === "\\") {
			current += char + (command[++index] ?? "");
		} else if (
			char === "&" &&
			(command[index - 1] === ">" || command[index - 1] === "<" || command[index + 1] === ">")
		) {
			// Redirections such as `2>&1` and `&>file` are not operators.
			current += char;
		} else if (char === ";" || char === "\n" || char === "|" || char === "&") {
			// `&&`, `||` and `|&` are one operator.
			if ((char === "&" || char === "|") && (command[index + 1] === char || command[index + 1] === "&")) index++;
			parts.push(current);
			current = "";
		} else {
			current += char;
		}
	}
	parts.push(current);
	return parts.map((part) => part.trim()).filter(Boolean);
}

/** Claude Code path patterns: `//abs`, `~/home`, `/relative-to-settings`, `relative-to-cwd`. */
function resolvePattern(pattern: string, baseDir: string, cwd: string): string {
	if (pattern.startsWith("//")) return pattern.slice(1);
	if (pattern.startsWith("~/")) return join(homedir(), pattern.slice(2));
	if (pattern.startsWith("/")) return join(baseDir, pattern.slice(1));
	return join(cwd, pattern);
}

// gitignore semantics: a pattern naming a directory also covers everything inside it.
function matchesPath(path: string, pattern: string): boolean {
	return (
		minimatch(path, pattern, { dot: true }) || minimatch(path, `${pattern.replace(/\/+$/, "")}/**`, { dot: true })
	);
}

/** The rule "always allow" saves for a call. */
export function suggestRule(call: ClaudeToolCall, cwd: string): string {
	if (call.name === "Bash" && typeof call.input.command === "string") {
		const words = (splitShellCommand(call.input.command)[0] ?? "").split(/\s+/);
		// `git status` or `npm run` name a command family; flags and paths are too specific.
		const prefix = words[1] && /^[A-Za-z0-9][\w:-]*$/.test(words[1]) ? `${words[0]} ${words[1]}` : words[0];
		return `Bash(${prefix}:*)`;
	}
	if (FILE_EDIT_TOOLS.has(call.name)) {
		const path = claudeToolPaths(call)[0];
		if (path) {
			const dir = relative(cwd, dirname(resolve(cwd, expandHome(path))));
			return dir && !dir.startsWith("..") && !isAbsolute(dir) ? `Edit(${dir}/**)` : "Edit";
		}
		return "Edit";
	}
	return call.name;
}

function expandHome(path: string): string {
	return path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

function isInside(root: string, path: string): boolean {
	const relativePath = relative(root, path);
	return relativePath === "" || (!relativePath.startsWith("..") && !isAbsolute(relativePath));
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
