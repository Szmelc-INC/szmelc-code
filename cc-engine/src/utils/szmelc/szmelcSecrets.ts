// src/utils/szmelc-code/szmelcSecrets.ts
//
// szmelc-code secret discovery and store. /secrets scans the environment for
// API keys and tokens, classifies them by provider, and imports chosen
// entries into ~/.szmelc/secrets.env (chmod 600). bin/szmelc-code sources that
// store before starting the engines and the router, so imported keys
// "attach" themselves to szmelc-router: its sources read well-known key_env
// names (DEEPSEEK_API_KEY, DASHSCOPE_API_KEY, ZAI_API_KEY, ...). Values are
// never displayed in full — only a masked preview (first/last few chars).

import { chmodSync, appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

export type SecretProviderInfo = {
  provider: string
  routeHint?: string // router route that lights up when this key is present
}

export type DiscoveredSecret = {
  name: string
  value: string
  masked: string
  imported: boolean
} & SecretProviderInfo

export function secretsStorePath(): string {
  return join(homedir(), '.szmelc-code', 'secrets.env')
}

/**
 * Known key families: full variable names map to a provider label and the
 * router route they enable. Everything else that merely looks like a secret
 * (suffix _KEY/_TOKEN/_SECRET) is classed as generic.
 */
const KNOWN: Array<{ test: RegExp } & SecretProviderInfo> = [
  { test: /^ANTHROPIC_API_KEY$|^ANTHROPIC_AUTH_TOKEN$/, provider: 'Anthropic-compatible API', routeHint: undefined },
  { test: /^ZAI_API_KEY$|^ZHIPU_API_KEY$|^Z_AI_API_KEY$/, provider: 'Z.ai / GLM', routeHint: 'zai*, glm preset' },
  { test: /^DEEPSEEK_API_KEY$/, provider: 'DeepSeek', routeHint: 'deepseek/*' },
  { test: /^DASHSCOPE_API_KEY$|^QWEN_API_KEY$/, provider: 'Qwen (DashScope)', routeHint: 'qwen preset, alibaba/*' },
  { test: /^MODELSCOPE_API_KEY$/, provider: 'ModelScope', routeHint: 'modelscope/*' },
  { test: /^OPENAI_API_KEY$/, provider: 'OpenAI-compatible', routeHint: undefined },
  { test: /^GEMINI_API_KEY$|^GOOGLE_API_KEY$/, provider: 'Google Gemini', routeHint: 'google/*' },
  { test: /^GROQ_API_KEY$/, provider: 'Groq', routeHint: 'groq/*' },
  { test: /^OPENROUTER_API_KEY$/, provider: 'OpenRouter', routeHint: 'openrouter/* free tier' },
  { test: /^MISTRAL_API_KEY$/, provider: 'Mistral', routeHint: 'mistral/*' },
  { test: /^XAI_API_KEY$/, provider: 'xAI', routeHint: 'xai/*' },
  { test: /^HF_TOKEN$|^HUGGINGFACE_API_KEY$|^HUGGING_FACE_HUB_TOKEN$/, provider: 'HuggingFace', routeHint: 'hf_router/*' },
  { test: /^TOGETHER_API_KEY$/, provider: 'Together', routeHint: 'together/*' },
  { test: /^FIREWORKS_API_KEY$/, provider: 'Fireworks', routeHint: 'fireworks/*' },
  { test: /^CEREBRAS_API_KEY$/, provider: 'Cerebras', routeHint: 'cerebras/*' },
  { test: /^SAMBANOVA_API_KEY$/, provider: 'SambaNova', routeHint: 'sambanova/*' },
  { test: /^PERPLEXITY_API_KEY$/, provider: 'Perplexity', routeHint: undefined },
  { test: /^DEEPINFRA_API_KEY$/, provider: 'DeepInfra', routeHint: 'deepinfra/*' },
  { test: /^NEBIUS_API_KEY$/, provider: 'Nebius', routeHint: 'nebius/*' },
  { test: /^NOVITA_API_KEY$/, provider: 'Novita', routeHint: 'novita/*' },
  { test: /^GLHF_API_KEY$/, provider: 'GLHF', routeHint: 'glhf/*' },
  { test: /^NVIDIA_API_KEY$|^NVIDIA_NIM_API_KEY$/, provider: 'NVIDIA NIM', routeHint: 'nvidia/*' },
  { test: /^GITHUB_TOKEN$|^GH_TOKEN$/, provider: 'GitHub', routeHint: 'github_models/*' },
]

const GENERIC_SECRET = /(_API_KEY|_TOKEN|_SECRET|_KEY)$/

export function classifySecret(name: string): SecretProviderInfo {
  for (const k of KNOWN) {
    if (k.test.test(name)) {
      return { provider: k.provider, routeHint: k.routeHint }
    }
  }
  if (GENERIC_SECRET.test(name)) {
    return { provider: 'generic secret', routeHint: undefined }
  }
  return { provider: 'unknown', routeHint: undefined }
}

/** Masked preview: full variable name is shown by callers; the VALUE is
 * reduced to a head+tail peek with the middle censored. */
export function maskSecret(value: string): string {
  const v = value.trim()
  if (v.length <= 12) return '••••••••'
  const head = v.slice(0, 4)
  const tail = v.length > 20 ? v.slice(-4) : ''
  return `${head}${'•'.repeat(8)}${tail ? '…' + tail : ''} (len ${v.length})`
}

/** Read the names currently persisted in the store. */
export function importedSecretNames(): Set<string> {
  const names = new Set<string>()
  const path = secretsStorePath()
  if (!existsSync(path)) return names
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=/)
    if (m) names.add(m[1]!)
  }
  return names
}

/** Scan the environment for secret-looking variables, classified. */
export function discoverSecrets(): DiscoveredSecret[] {
  const imported = importedSecretNames()
  const found: DiscoveredSecret[] = []
  for (const [name, value] of Object.entries(process.env)) {
    if (!value || value.length < 8) continue
    const known = KNOWN.some(k => k.test.test(name))
    if (!known && !GENERIC_SECRET.test(name)) continue
    // Skip values that are clearly not credentials (paths, urls, flags)
    if (value.startsWith('/') || value.startsWith('http') || /\s/.test(value)) continue
    found.push({
      name,
      value,
      masked: maskSecret(value),
      imported: imported.has(name),
      ...classifySecret(name),
    })
  }
  found.sort((a, b) => Number(a.imported) - Number(b.imported) || a.name.localeCompare(b.name))
  return found
}

function ensureStore(): string {
  const path = secretsStorePath()
  mkdirSync(join(homedir(), '.szmelc-code'), { recursive: true })
  if (!existsSync(path)) {
    writeFileSync(
      path,
      '# szmelc-code secret store — sourced by bin/szmelc-code before engines/router start.\n',
      { mode: 0o600 },
    )
  }
  try {
    chmodSync(path, 0o600)
  } catch {
    /* best effort */
  }
  return path
}

/** Import (persist) one secret. Returns false if it was already stored. */
export function importSecret(name: string, value: string): boolean {
  if (importedSecretNames().has(name)) return false
  const path = ensureStore()
  const safeValue = value.replace(/[\r\n]/g, '')
  appendFileSync(path, `${name}=${safeValue}\n`, { mode: 0o600 })
  try {
    chmodSync(path, 0o600)
  } catch {
    /* best effort */
  }
  // Make it live for this process too (router children inherit).
  process.env[name] = safeValue
  return true
}

/** Remove a secret from the store. Returns false if it was not stored. */
export function removeSecret(name: string): boolean {
  const path = secretsStorePath()
  if (!existsSync(path)) return false
  const lines = readFileSync(path, 'utf8').split('\n')
  const kept = lines.filter(l => !l.startsWith(`${name}=`))
  if (kept.length === lines.length) return false
  writeFileSync(path, kept.join('\n'), { mode: 0o600 })
  delete process.env[name]
  return true
}
