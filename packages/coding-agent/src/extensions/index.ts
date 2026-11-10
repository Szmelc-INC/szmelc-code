import type { InlineExtension } from "../core/extensions/types.ts";
import claudeCodeExtension from "./claude-code/index.ts";
import codemodeExtension from "./codemode/index.ts";
import compatExtension from "./compat/index.ts";
import contextLedgerExtension from "./context-ledger/index.ts";
import llamaExtension from "./llama/index.ts";
import localModelsExtension from "./local-models/index.ts";
import mcpExtension from "./mcp/index.ts";
import profilesExtension from "./profiles/index.ts";
import subagentsExtension from "./subagents/index.ts";
import toolSearchExtension from "./tool-search/index.ts";

export const builtInExtensions: InlineExtension[] = [
	{ name: "llama.cpp", factory: llamaExtension, builtin: true },
	{ name: "local-models", factory: localModelsExtension, builtin: true },
	{ name: "context-ledger", factory: contextLedgerExtension, builtin: true },
	// Replaceable: an extension that registers `codemode`, `tool_search`, or `/mcp` (such as a third-party
	// MCP extension) takes over instead of running alongside the built-in one.
	{ name: "codemode", factory: codemodeExtension, replaceable: true, builtin: true },
	{ name: "tool-search", factory: toolSearchExtension, replaceable: true, builtin: true },
	{ name: "mcp", factory: mcpExtension, replaceable: true, builtin: true },
	{ name: "profiles", factory: profilesExtension, builtin: true },
	{ name: "compat", factory: compatExtension, builtin: true },
	{ name: "claude-code", factory: claudeCodeExtension, builtin: true },
	{ name: "subagents", factory: subagentsExtension, builtin: true },
];
