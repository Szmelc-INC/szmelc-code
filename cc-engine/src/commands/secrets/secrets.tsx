// /secrets — find and manage API keys/tokens from your environment.
//
// Lists every secret-looking variable (full NAME always shown, VALUE always
// masked), auto-classifies providers (Z.ai/GLM, DeepSeek, Qwen, OpenRouter,
// …), and imports chosen entries into ~/.szmelc/secrets.env (chmod 600).
// bin/szmelc-code sources that store before starting the engines and the router,
// so an imported DEEPSEEK_API_KEY or DASHSCOPE_API_KEY attaches itself to
// szmelc-router's sources at the next start. Manual add/remove included.

import * as React from 'react'
import { Text } from '../../ink.js'
import { Pane } from '../../components/design-system/Pane.js'
import { Select, type OptionWithDescription } from '../../components/CustomSelect/index.js'
import TextInput from '../../components/TextInput.js'
import type { LocalJSXCommandOnDone } from '../../types/command.js'
import {
  discoverSecrets,
  importSecret,
  removeSecret,
  secretsStorePath,
  type DiscoveredSecret,
} from '../../utils/szmelc-code/szmelcSecrets.js'

type Mode =
  | { kind: 'list' }
  | { kind: 'manual-name' }
  | { kind: 'manual-value'; name: string }

function SecretsManager({ onDone }: { onDone: LocalJSXCommandOnDone }) {
  const [mode, setMode] = React.useState<Mode>({ kind: 'list' })
  const [tick, setTick] = React.useState(0)
  // Re-scan on each render tick so import/remove actions update the list.
  const secrets = React.useMemo(
    () => discoverSecrets(),
    [tick],
  )
  const importedCount = secrets.filter(s => s.imported).length

  if (mode.kind === 'manual-name') {
    return (
      <Pane title="Secrets — add manually">
        <TextInput
          placeholder="Variable name, e.g. OPENROUTER_API_KEY"
          value=""
          onChange={() => {}}
          onSubmit={name => {
            const clean = name.trim().toUpperCase()
            if (!/^[A-Z_][A-Z0-9_]*$/.test(clean)) {
              onDone(`Invalid variable name: ${name.trim()}`)
              return
            }
            setMode({ kind: 'manual-value', name: clean })
          }}
        />
        <Text dimColor>Enter to continue · Esc to cancel</Text>
      </Pane>
    )
  }

  if (mode.kind === 'manual-value') {
    return (
      <Pane title={`Secrets — set ${mode.name}`}>
        <TextInput
          placeholder="Paste the secret (it is stored masked; never displayed in full)"
          value=""
          onChange={() => {}}
          onSubmit={value => {
            const v = value.trim()
            if (v.length < 8) {
              onDone('Secret too short, nothing stored')
              return
            }
            importSecret(mode.name, v)
            setMode({ kind: 'list' })
            setTick(t => t + 1)
          }}
        />
        <Text dimColor>Enter to store · Esc to cancel</Text>
      </Pane>
    )
  }

  const options: OptionWithDescription<string>[] = []

  if (secrets.length === 0) {
    options.push({ label: 'Add a secret manually…', value: '__add__' })
    options.push({ label: 'Close', value: '__close__' })
  } else {
    options.push({ label: 'Add a secret manually…', value: '__add__' })
    for (const s of secrets) {
      const flag = s.imported ? '[imported]' : '[found]   '
      const hint = s.routeHint ? ` · router: ${s.routeHint}` : ''
      options.push({
        label: `${flag} ${s.name}`,
        value: s.name,
        description: `${s.provider} · ${s.masked}${hint}`,
      })
    }
    options.push({ label: 'Close', value: '__close__' })
  }

  return (
    <Pane title={`Secrets (${importedCount} imported → ${secretsStorePath()})`}>
      <Text dimColor>
        Values are masked (first/last chars only). Imported keys are sourced by
        bin/szmelc-code and attach to szmelc-router's sources by variable name.
      </Text>
      <Select<string>
        options={options}
        focusValue={options[0]?.value}
        onChange={value => {
          if (value === '__close__') {
            onDone(
              importedCount > 0
                ? `${importedCount} secret(s) in ${secretsStorePath()} — available to the router on next start`
                : 'No changes',
            )
            return
          }
          if (value === '__add__') {
            setMode({ kind: 'manual-name' })
            return
          }
          const secret = secrets.find(s => s.name === value)
          if (!secret) return
          if (secret.imported) {
            removeSecret(secret.name)
          } else {
            importSecret(secret.name, secret.value)
          }
          setTick(t => t + 1)
        }}
      />
      <Text dimColor>Enter toggles import/remove · Esc closes</Text>
    </Pane>
  )
}

export async function call(
  onDone: LocalJSXCommandOnDone,
): Promise<React.ReactNode> {
  return <SecretsManager onDone={onDone} />
}
