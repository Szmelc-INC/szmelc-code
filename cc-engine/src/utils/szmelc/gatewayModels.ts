// src/utils/szmelc-code/gatewayModels.ts
//
// szmelc-code gateway model discovery. When ANTHROPIC_BASE_URL points at a
// non-first-party gateway (szmelc-router, an OpenAI-compatible proxy, a
// local Ollama/LM Studio server), GET <base>/v1/models tells us which
// models the gateway can ACTUALLY serve. Results are cached in the global
// config and merged into the /model picker; the /models command renders
// them with Local/Remote tabs.

import axios from 'axios'
import { logForDebugging } from '../debug.js'
import { getGlobalConfig, saveGlobalConfig } from '../config.js'
import { isFirstPartyAnthropicBaseUrl } from '../model/providers.js'
import type { ModelOption } from '../model/modelOptions.js'

export type GatewayModelGroup = 'local' | 'remote'

export type GatewayModel = {
  id: string
  group: GatewayModelGroup
}

export type GatewayCatalog = {
  baseUrl: string
  host: string
  models: GatewayModel[]
  fetchedAt: string
  error?: string
}

const LOCAL_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^0\.0\.0\.0$/,
  /^\[?::1\]?$/,
  /^192\.168\./,
  /^10\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /\.local$/i,
]

export function isLocalHost(host: string): boolean {
  const bare = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '')
  return LOCAL_HOST_PATTERNS.some(p => p.test(bare))
}

export function gatewayBaseUrl(): string | null {
  const base = process.env.ANTHROPIC_BASE_URL
  if (!base) return null
  if (isFirstPartyAnthropicBaseUrl()) return null
  return base.replace(/\/+$/, '')
}

function providerLabel(id: string): string {
  // "ollama/lfm3" -> Ollama; plain ids keep no provider tag.
  const slash = id.indexOf('/')
  if (slash <= 0) return ''
  const p = id.slice(0, slash)
  return p.charAt(0).toUpperCase() + p.slice(1)
}

function toOption(m: GatewayModel): ModelOption {
  const provider = providerLabel(m.id)
  return {
    value: m.id,
    label: `[${m.group === 'local' ? 'Local' : 'Remote'}] ${m.id}`,
    description: `${provider ? `${provider} · ` : ''}available via ${m.group} gateway (${m.group === 'local' ? 'localhost / LAN' : 'API'})`,
  }
}

export function optionsFromCatalog(catalog: GatewayCatalog): ModelOption[] {
  return catalog.models.map(toOption)
}

/** Fetch the live catalog from the configured gateway. Never throws. */
export async function fetchGatewayCatalog(): Promise<GatewayCatalog | null> {
  const base = gatewayBaseUrl()
  if (!base) {
    logForDebugging('[szmelc-code gateway] no non-first-party ANTHROPIC_BASE_URL')
    return null
  }
  let host = ''
  try {
    host = new URL(base).host
  } catch {
    logForDebugging(`[szmelc-code gateway] unparseable base url ${base}`)
    return null
  }
  const catalog: GatewayCatalog = {
    baseUrl: base,
    host,
    models: [],
    fetchedAt: new Date().toISOString(),
  }
  try {
    const response = await axios.get(`${base}/v1/models`, { timeout: 5000 })
    const data = response.data?.data
    if (Array.isArray(data)) {
      const seen = new Set<string>()
      for (const entry of data) {
        const id = typeof entry === 'string' ? entry : entry?.id
        if (typeof id !== 'string' || id.length === 0) continue
        if (seen.has(id)) continue
        seen.add(id)
        catalog.models.push({
          id,
          group: isLocalHost(host) ? 'local' : 'remote',
        })
      }
    }
    logForDebugging(
      `[szmelc-code gateway] ${catalog.models.length} models from ${base}`,
    )
  } catch (error) {
    catalog.error =
      axios.isAxiosError(error)
        ? (error.response?.status ?? error.code ?? 'error')
        : 'error'
    logForDebugging(`[szmelc-code gateway] fetch failed: ${catalog.error}`)
  }
  return catalog
}

/** Persist a catalog snapshot to the global config cache. */
export function saveGatewayCatalog(catalog: GatewayCatalog): void {
  saveGlobalConfig(current => ({
    ...current,
    szmelcGatewayModelsCache: catalog,
  }))
}

export function getCachedGatewayCatalog(): GatewayCatalog | null {
  const cached = getGlobalConfig().szmelcGatewayModelsCache
  if (!cached || !Array.isArray(cached.models)) return null
  return cached
}

/**
 * Refresh the cache if the configured base URL changed since the snapshot
 * was taken (otherwise leave it — startup calls this opportunistically).
 */
export async function refreshGatewayCatalog(force = false): Promise<void> {
  const base = gatewayBaseUrl()
  if (!base) return
  const cached = getCachedGatewayCatalog()
  if (!force && cached && cached.baseUrl === base && !cached.error) return
  const catalog = await fetchGatewayCatalog()
  if (catalog) saveGatewayCatalog(catalog)
}
