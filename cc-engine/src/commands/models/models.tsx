// /models — gateway-backed model browser with Local/Remote tabs.
// Shows ONLY the models the configured gateway (szmelc-router, Ollama or
// LM Studio proxy at ANTHROPIC_BASE_URL) actually serves right now, fetched
// live from GET /v1/models. Without a gateway it falls back to the standard
// model picker options. Manual model-id entry is always available.

import * as React from 'react'
import { Text } from '../../ink.js'
import { Pane } from '../../components/design-system/Pane.js'
import { Tab, Tabs } from '../../components/design-system/Tabs.js'
import { Select, type OptionWithDescription } from '../../components/CustomSelect/index.js'
import TextInput from '../../components/TextInput.js'
import { useSetAppState } from '../../state/AppState.js'
import type { LocalJSXCommandOnDone } from '../../types/command.js'
import {
  fetchGatewayCatalog,
  gatewayBaseUrl,
  getCachedGatewayCatalog,
  isLocalHost,
  saveGatewayCatalog,
  type GatewayCatalog,
} from '../../utils/szmelc-code/gatewayModels.js'
import { getModelOptions } from '../../utils/model/modelOptions.js'

const MANUAL = '__szmelc_manual__'

function GatewayModelsBrowser({ onDone }: { onDone: LocalJSXCommandOnDone }) {
  const setAppState = useSetAppState()
  const [catalog, setCatalog] = React.useState<GatewayCatalog | null>(() =>
    getCachedGatewayCatalog(),
  )
  const [loading, setLoading] = React.useState(true)
  const [manualMode, setManualMode] = React.useState(false)

  React.useEffect(() => {
    let cancelled = false
    void (async () => {
      const fresh = await fetchGatewayCatalog()
      if (cancelled) return
      if (fresh) {
        saveGatewayCatalog(fresh)
        setCatalog(fresh)
      }
      setLoading(false)
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const applyModel = (model: string, note?: string) => {
    setAppState(prev => ({
      ...prev,
      mainLoopModel: model,
      mainLoopModelForSession: null,
    }))
    onDone(`Set model to ${model}${note ? ` (${note})` : ''}`)
  }

  if (loading && !catalog) {
    return (
      <Pane title="Models">
        <Text>Querying gateway {gatewayBaseUrl() ?? ''}/v1/models …</Text>
      </Pane>
    )
  }

  if (manualMode) {
    return (
      <Pane title="Models — enter model id">
        <TextInput
          placeholder="e.g. ollama/lfm3 or groq/llama-3.3-70b-versatile"
          value=""
          onChange={() => {}}
          onSubmit={value => {
            const id = value.trim()
            if (id) applyModel(id, 'manual entry')
            else onDone('No model id entered')
          }}
        />
        <Text dimColor>Enter to apply · Esc to go back</Text>
      </Pane>
    )
  }

  if (!catalog) {
    // No gateway configured: fall back to the standard options.
    const options: OptionWithDescription<string>[] = getModelOptions().map(o => ({
      label: o.label,
      value: String(o.value),
      description: o.description,
    }))
    options.push({ label: 'Enter model id manually…', value: MANUAL })
    return (
      <Pane title="Models (no gateway configured)">
        <Text dimColor>
          Tip: start with szmelc-code --with-router (or set ANTHROPIC_BASE_URL) to browse Local and Remote models.
        </Text>
        <Select<string>
          options={options}
          focusValue={options[0]?.value}
          onChange={value => {
            if (value === MANUAL) setManualMode(true)
            else applyModel(value)
          }}
        />
      </Pane>
    )
  }

  if (catalog.error && catalog.models.length === 0) {
    return (
      <Pane title="Models">
        <Text color="error">
          Gateway {catalog.baseUrl} not reachable ({catalog.error}).
        </Text>
        <Text> Start it with: szmelc-code router start (or --with-router)</Text>
        <Select<string>
          options={[
            { label: 'Retry', value: '__retry__' },
            { label: 'Enter model id manually…', value: MANUAL },
          ]}
          focusValue="__retry__"
          onChange={value => {
            if (value === '__retry__') {
              setLoading(true)
              void (async () => {
                const fresh = await fetchGatewayCatalog()
                if (fresh) {
                  saveGatewayCatalog(fresh)
                  setCatalog(fresh)
                }
                setLoading(false)
              })()
            } else {
              setManualMode(true)
            }
          }}
        />
      </Pane>
    )
  }

  const localModels = catalog.models.filter(m => m.group === 'local')
  const remoteModels = catalog.models.filter(m => m.group === 'remote')
  const hostIsLocal = isLocalHost(catalog.host)
  const defaultTab = localModels.length > 0 || (hostIsLocal && catalog.models.length > 0) ? 'local' : 'remote'

  const groupOptions = (group: 'local' | 'remote'): OptionWithDescription<string>[] => {
    const opts: OptionWithDescription<string>[] = catalog.models
      .filter(m => m.group === group)
      .map(m => ({
        label: m.id,
        value: m.id,
        description: `available via ${catalog.baseUrl}`,
      }))
    opts.push({ label: 'Enter model id manually…', value: MANUAL })
    return opts
  }

  return (
    <Tabs title={`Models via ${catalog.host} (${catalog.models.length} available)`} defaultTab={defaultTab}>
      <Tab title={`Local (${localModels.length})`} id="local">
        <Text dimColor>Ollama, LM Studio, vLLM and other localhost/LAN sources</Text>
        <Select<string>
          options={groupOptions('local')}
          onChange={value => {
            if (value === MANUAL) setManualMode(true)
            else applyModel(value, 'local')
          }}
        />
      </Tab>
      <Tab title={`Remote (${remoteModels.length})`} id="remote">
        <Text dimColor>Models served through the gateway's remote API sources</Text>
        <Select<string>
          options={groupOptions('remote')}
          onChange={value => {
            if (value === MANUAL) setManualMode(true)
            else applyModel(value, 'remote')
          }}
        />
      </Tab>
    </Tabs>
  )
}

function ApplyModel({ model, onDone }: { model: string; onDone: LocalJSXCommandOnDone }) {
  const setAppState = useSetAppState()
  React.useEffect(() => {
    setAppState(prev => ({
      ...prev,
      mainLoopModel: model,
      mainLoopModelForSession: null,
    }))
    onDone(`Set model to ${model}`)
  }, [])
  return null
}

export async function call(
  onDone: LocalJSXCommandOnDone,
  _context: unknown,
  args?: string,
): Promise<React.ReactNode> {
  // /models <model-id> applies directly, like /model does.
  const arg = args?.trim()
  if (arg && !arg.startsWith('-')) {
    return <ApplyModel model={arg} onDone={onDone} />
  }
  return <GatewayModelsBrowser onDone={onDone} />
}
