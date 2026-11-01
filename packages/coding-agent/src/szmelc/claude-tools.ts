// Claude Code's names and input shapes for pi's built-in tools, for hooks and permission rules written for Claude Code.

/** A tool call as Claude Code names and shapes it. */
export interface ClaudeToolCall {
	name: string;
	input: Record<string, unknown>;
}

/** Claude Code tool names for pi tools whose name differs. MCP and extension tools keep their names. */
const CLAUDE_NAMES: Record<string, string> = {
	read: "Read",
	write: "Write",
	edit: "Edit",
	bash: "Bash",
	powershell: "PowerShell",
	grep: "Grep",
	find: "Glob",
	ls: "LS",
	subagent: "Task",
};

/** Tools that change files, which Claude Code's `Edit(...)` rules and acceptEdits mode cover. */
export const FILE_EDIT_TOOLS: ReadonlySet<string> = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

/** Tools that only read, which Claude Code runs without asking in its default mode. */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set(["Read", "Grep", "Glob", "LS", "NotebookRead"]);

/** Convert a pi tool call to Claude Code's name and input. */
export function toClaudeToolCall(toolName: string, input: Record<string, unknown>): ClaudeToolCall {
	switch (toolName) {
		case "read":
			return { name: "Read", input: rename(input, { path: "file_path" }) };
		case "write":
			return { name: "Write", input: rename(input, { path: "file_path" }) };
		case "edit":
			return toClaudeEdit(input);
		case "bash":
			// pi counts the timeout in seconds, Claude Code in milliseconds.
			return {
				name: "Bash",
				input: {
					command: input.command,
					...(typeof input.timeout === "number" ? { timeout: input.timeout * 1000 } : {}),
				},
			};
		case "grep":
			return {
				name: "Grep",
				input: compact({
					pattern: input.pattern,
					path: input.path,
					glob: input.glob,
					"-i": input.ignoreCase,
					"-C": input.context,
					head_limit: input.limit,
					output_mode: "content",
				}),
			};
		case "find":
			return { name: "Glob", input: compact({ pattern: input.pattern, path: input.path }) };
		case "ls":
			return { name: "LS", input: compact({ path: input.path }) };
		default:
			return { name: CLAUDE_NAMES[toolName] ?? toolName, input };
	}
}

function toClaudeEdit(input: Record<string, unknown>): ClaudeToolCall {
	const edits = Array.isArray(input.edits) ? input.edits.filter(isRecord) : [];
	const file_path = input.path;
	if (edits.length === 1) {
		return {
			name: "Edit",
			input: { file_path, old_string: edits[0].oldText, new_string: edits[0].newText, replace_all: false },
		};
	}
	return {
		name: "MultiEdit",
		input: { file_path, edits: edits.map((edit) => ({ old_string: edit.oldText, new_string: edit.newText })) },
	};
}

/**
 * Apply a Claude Code input (a hook's `updatedInput`) to a pi tool's input. Fields the hook did not
 * return keep their pi values; unknown tools take the hook's input as it is.
 */
export function fromClaudeToolInput(
	toolName: string,
	input: Record<string, unknown>,
	claudeInput: Record<string, unknown>,
): Record<string, unknown> {
	switch (toolName) {
		case "read":
		case "write":
			return { ...input, ...rename(claudeInput, { file_path: "path" }) };
		case "edit": {
			const path = claudeInput.file_path ?? input.path;
			if (Array.isArray(claudeInput.edits)) {
				const edits = claudeInput.edits
					.filter(isRecord)
					.map((edit) => ({ oldText: edit.old_string, newText: edit.new_string }));
				return { ...input, path, edits };
			}
			if (typeof claudeInput.old_string === "string") {
				return { ...input, path, edits: [{ oldText: claudeInput.old_string, newText: claudeInput.new_string }] };
			}
			return { ...input, path };
		}
		case "bash":
			return {
				...input,
				...(typeof claudeInput.command === "string" ? { command: claudeInput.command } : {}),
				...(typeof claudeInput.timeout === "number" ? { timeout: Math.ceil(claudeInput.timeout / 1000) } : {}),
			};
		case "grep":
			return {
				...input,
				...compact({
					pattern: claudeInput.pattern,
					path: claudeInput.path,
					glob: claudeInput.glob,
					ignoreCase: claudeInput["-i"],
					context: claudeInput["-C"],
					limit: claudeInput.head_limit,
				}),
			};
		case "find":
		case "ls":
			return { ...input, ...compact({ pattern: claudeInput.pattern, path: claudeInput.path }) };
		default:
			return claudeInput;
	}
}

/** The file paths a Claude Code tool call reads or changes, for Read(...) and Edit(...) rules. */
export function claudeToolPaths(call: ClaudeToolCall): string[] {
	const path = call.input.file_path ?? call.input.path ?? call.input.notebook_path;
	return typeof path === "string" && path !== "" ? [path] : [];
}

function rename(input: Record<string, unknown>, names: Record<string, string>): Record<string, unknown> {
	return Object.fromEntries(Object.entries(input).map(([key, value]) => [names[key] ?? key, value]));
}

function compact(input: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
