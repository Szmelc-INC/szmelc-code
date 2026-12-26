// src/utils/zcodeCompat.ts
//
// ZCode ecosystem compat (see docs/AMALGAM.md). ZCode's resource formats are
// deliberately Claude-Code-shaped (.zcode-plugin manifests recognize
// .claude-plugin, skills/commands are SKILL.md/.md files), and the .agents/
// scopes are shared with other harnesses (DeepSeek dsh reads .agents/,
// opencode implements the Agent Skills standard). szmelc-code therefore discovers
// the .zcode and .agents scopes alongside .claude everywhere:
//
//   skills/commands:  ~/.zcode/<subdir>, ~/.agents/<subdir>,
//                     <repo>/.zcode/<subdir>, <repo>/.agents/<subdir>
//   MCP:              ~/.zcode/cli/config.json (mcp.servers),
//                     ~/.agents/mcp.json (mcpServers),
//                     <repo>/.zcode/config.json (mcp.servers),
//                     <repo>/.agents/mcp.json (mcpServers)
//   plugins:          .zcode-plugin/plugin.json manifest (see pluginLoader)
//
// All helpers are read-only and treat missing files/dirs as absent.

import { readFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

export const ZCODE_SCOPES = ['.zcode', '.agents'] as const

/** User-scope dirs for a resource subdir, in ZCode precedence order. */
export function zcodeUserSubdirs(subdir: string): string[] {
  return ZCODE_SCOPES.map(scope => join(homedir(), scope, subdir))
}

/** Workspace-scope dirs for a resource subdir at one directory level. */
export function zcodeProjectSubdirs(current: string, subdir: string): string[] {
  return ZCODE_SCOPES.map(scope => join(current, scope, subdir))
}

/**
 * Read MCP servers from a ZCode-style config file. Two shapes are accepted:
 * ZCode's nested `mcp.servers` (used by config.json) and the flat
 * `mcpServers` (used by .agents/mcp.json). Returns undefined when the file
 * is missing, malformed, or declares no servers.
 */
export function readZcodeMcpServers(
  path: string,
): Record<string, unknown> | undefined {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf-8'))
    if (!raw || typeof raw !== 'object') return undefined
    const obj = raw as {
      mcp?: { servers?: Record<string, unknown> }
      mcpServers?: Record<string, unknown>
    }
    if (obj.mcp?.servers && typeof obj.mcp.servers === 'object') {
      return obj.mcp.servers
    }
    if (obj.mcpServers && typeof obj.mcpServers === 'object') {
      return obj.mcpServers
    }
  } catch {
    /* missing or malformed: treated as absent */
  }
  return undefined
}

/** User-scope MCP config paths, ZCode precedence order. */
export function zcodeUserMcpPaths(): string[] {
  return [
    join(homedir(), '.zcode', 'cli', 'config.json'),
    join(homedir(), '.agents', 'mcp.json'),
  ]
}

/** Workspace-scope MCP config paths at one directory level. */
export function zcodeWorkspaceMcpPaths(current: string): string[] {
  return [
    join(current, '.zcode', 'config.json'),
    join(current, '.agents', 'mcp.json'),
  ]
}
