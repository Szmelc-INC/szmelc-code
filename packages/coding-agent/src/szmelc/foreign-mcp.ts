// MCP server lists of other harnesses (Claude Code, Gemini CLI, Qwen Code, Codex, opencode, pi), converted to pi's server config.
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { McpExposure, McpServerConfig } from "../core/mcp-servers.ts";
import { stripJsonComments } from "../utils/json.ts";
import { pathsEqual, resolvePath } from "../utils/paths.ts";
import { stripBom } from "../utils/text.ts";
import type { ForeignMcpFormat } from "./compat-config.ts";
import { parseToml } from "./toml.ts";

/** A server read from another harness's config. */
export interface ForeignMcpServer {
	name: string;
	config: McpServerConfig;
	source: string;
}

/** Servers and the entries that could not be converted. */
export interface ForeignMcpResult {
	servers: ForeignMcpServer[];
	warnings: string[];
}

type Entry = Record<string, unknown>;

/** Fields every server config shares, apart from how it is reached. */
interface ServerFields {
	exposure?: McpExposure;
	description?: string;
	enabled?: boolean;
	timeout?: number;
	toolExposure?: Record<string, McpExposure>;
}

/** Read one file of MCP servers; `cwd` selects Claude Code's per-project servers in ~/.claude.json (`claudeLocal`). */
export function readForeignMcpServers(
	file: string,
	format: ForeignMcpFormat,
	cwd: string,
	exposure: McpExposure,
): ForeignMcpResult {
	const result: ForeignMcpResult = { servers: [], warnings: [] };
	let text: string;
	try {
		text = stripBom(readFileSync(file, "utf-8"));
	} catch (error) {
		result.warnings.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
		return result;
	}
	let entries: Array<[string, Entry]>;
	try {
		entries = listEntries(text, format, cwd);
	} catch (error) {
		result.warnings.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
		return result;
	}
	for (const [rawName, entry] of entries) {
		// pi names allow letters, digits, "_" and "-" only.
		const name = rawName.replace(/[^A-Za-z0-9_-]/g, "_");
		const converted = convertEntry(entry, format, exposure);
		if (typeof converted === "string") {
			result.warnings.push(`${file}: server "${rawName}" skipped: ${converted}`);
		} else {
			result.servers.push({ name, config: converted, source: file });
		}
	}
	return result;
}

function listEntries(text: string, format: ForeignMcpFormat, cwd: string): Array<[string, Entry]> {
	switch (format) {
		case "codex":
			return records(parseToml(text).mcp_servers);
		case "opencode":
			return records(asRecord(JSON.parse(stripJsonComments(text))).mcp);
		case "claudeLocal":
			return claudeProjectEntries(JSON.parse(text), cwd);
		case "mcpServers":
		case "gemini":
			return records(asRecord(JSON.parse(stripJsonComments(text))).mcpServers);
	}
}

// ~/.claude.json keeps servers added with `claude mcp add` (local scope) under projects["/abs/path"].
function claudeProjectEntries(data: unknown, cwd: string): Array<[string, Entry]> {
	const projects = asRecord(asRecord(data).projects);
	let dir = resolvePath(cwd);
	while (true) {
		const key = Object.keys(projects).find((path) => pathsEqual(resolvePath(path), dir));
		if (key !== undefined) return records(asRecord(projects[key]).mcpServers);
		const parent = dirname(dir);
		if (parent === dir) return [];
		dir = parent;
	}
}

function convertEntry(entry: Entry, format: ForeignMcpFormat, exposure: McpExposure): McpServerConfig | string {
	switch (format) {
		case "opencode":
			return convertOpencode(entry, exposure);
		case "codex":
			return convertCodex(entry, exposure);
		case "gemini":
			return convertGemini(entry, exposure);
		case "claudeLocal":
		case "mcpServers":
			return convertMcpServersEntry(entry, exposure);
	}
}

/** Claude Code's .mcp.json and ~/.claude.json, and pi's own mcp.json. */
function convertMcpServersEntry(entry: Entry, exposure: McpExposure): McpServerConfig | string {
	if (entry.type === "sse") return "SSE servers are not supported; use the server's streamable HTTP URL";
	// pi's own mcp.json may already carry pi fields such as exposure and description.
	const piFields = pickPiFields(entry, exposure);
	if (typeof entry.url === "string") {
		return { ...piFields, type: "http", url: expand(entry.url), ...stringRecordField("headers", entry.headers) };
	}
	return stdioConfig(entry.command, entry.args, entry.env, entry.cwd, piFields);
}

/** Gemini CLI and Qwen Code settings.json: `httpUrl` is streamable HTTP, `url` is SSE. */
function convertGemini(entry: Entry, exposure: McpExposure): McpServerConfig | string {
	const piFields = { ...pickPiFields({}, exposure), ...toolFilter(entry.includeTools, entry.excludeTools, exposure) };
	if (typeof entry.httpUrl === "string") {
		return { ...piFields, type: "http", url: expand(entry.httpUrl), ...stringRecordField("headers", entry.headers) };
	}
	if (typeof entry.url === "string") return "SSE servers are not supported";
	return stdioConfig(entry.command, entry.args, entry.env, entry.cwd, piFields);
}

/** Codex config.toml `[mcp_servers.<name>]`. */
function convertCodex(entry: Entry, exposure: McpExposure): McpServerConfig | string {
	const piFields = {
		...pickPiFields({}, exposure),
		...toolFilter(entry.enabled_tools, entry.disabled_tools, exposure),
		...(entry.enabled === false ? { enabled: false } : {}),
	};
	if (typeof entry.url === "string") {
		const headers: Record<string, string> = { ...(asStringRecord(entry.http_headers) ?? {}) };
		if (typeof entry.bearer_token_env_var === "string") {
			headers.Authorization = `Bearer \${${entry.bearer_token_env_var}}`;
		}
		return { ...piFields, type: "http", url: expand(entry.url), ...stringRecordField("headers", headers) };
	}
	return stdioConfig(entry.command, entry.args, entry.env, entry.cwd, piFields);
}

/** opencode.json(c) `mcp`: `local` servers give the command as one array. */
function convertOpencode(entry: Entry, exposure: McpExposure): McpServerConfig | string {
	const piFields = { ...pickPiFields({}, exposure), ...(entry.enabled === false ? { enabled: false } : {}) };
	if (entry.type === "remote") {
		if (typeof entry.url !== "string") return "remote server without url";
		return { ...piFields, type: "http", url: expand(entry.url), ...stringRecordField("headers", entry.headers) };
	}
	const command = Array.isArray(entry.command) ? entry.command : [];
	return stdioConfig(command[0], command.slice(1), entry.environment, undefined, piFields);
}

function stdioConfig(
	command: unknown,
	args: unknown,
	env: unknown,
	cwd: unknown,
	piFields: ServerFields,
): McpServerConfig | string {
	if (typeof command !== "string" || command === "") return "no command or url";
	if (args !== undefined && !(Array.isArray(args) && args.every((arg) => typeof arg === "string"))) {
		return "args must be strings";
	}
	return {
		...piFields,
		type: "stdio",
		command: expand(command),
		...(args ? { args: (args as string[]).map(expand) } : {}),
		...stringRecordField("env", env),
		...(typeof cwd === "string" ? { cwd: expand(cwd) } : {}),
	};
}

function pickPiFields(entry: Entry, exposure: McpExposure): ServerFields {
	const fields: ServerFields = { exposure };
	if (typeof entry.exposure === "string") fields.exposure = entry.exposure as McpExposure;
	if (typeof entry.description === "string") fields.description = entry.description;
	if (typeof entry.enabled === "boolean") fields.enabled = entry.enabled;
	if (typeof entry.timeout === "number") fields.timeout = entry.timeout;
	const toolExposure = asStringRecord(entry.toolExposure);
	if (toolExposure) fields.toolExposure = toolExposure as Record<string, McpExposure>;
	return fields;
}

/** An allow list hides every other tool; a deny list hides the listed ones. */
function toolFilter(allowed: unknown, denied: unknown, exposure: McpExposure): ServerFields {
	const allow = Array.isArray(allowed) ? allowed.filter((tool) => typeof tool === "string") : [];
	const deny = Array.isArray(denied) ? denied.filter((tool) => typeof tool === "string") : [];
	if (allow.length === 0 && deny.length === 0) return {};
	const toolExposure: Record<string, McpExposure> = {};
	for (const tool of allow) toolExposure[tool] = exposure;
	for (const tool of deny) toolExposure[tool] = "hidden";
	return allow.length > 0 ? { exposure: "hidden", toolExposure } : { toolExposure };
}

function stringRecordField(key: "env" | "headers", value: unknown): Record<string, Record<string, string>> {
	const record = asStringRecord(value);
	if (!record || Object.keys(record).length === 0) return {};
	return { [key]: Object.fromEntries(Object.entries(record).map(([name, text]) => [name, expand(text)])) };
}

/**
 * Expand `${NAME}` and `${NAME:-default}` the way Claude Code does. Unknown variables without a default
 * stay as written, so pi can still resolve them when the server starts.
 */
function expand(value: string): string {
	return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (match, name: string, fallback?: string) => {
		const env = process.env[name];
		if (env !== undefined && env !== "") return env;
		return fallback ?? match;
	});
}

function records(value: unknown): Array<[string, Entry]> {
	return Object.entries(asRecord(value)).filter((entry): entry is [string, Entry] => isRecord(entry[1]));
}

function asRecord(value: unknown): Record<string, unknown> {
	return isRecord(value) ? value : {};
}

function asStringRecord(value: unknown): Record<string, string> | undefined {
	if (!isRecord(value)) return undefined;
	const entries = Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string");
	return Object.fromEntries(entries);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
