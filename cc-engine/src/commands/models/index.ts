import type { Command } from '../../commands.js'

export default {
  type: 'local-jsx',
  name: 'models',
  description:
    'Browse models the gateway actually serves — Local (Ollama, LM Studio, LAN) and Remote (router sources) tabs',
  argumentHint: '[model-id]',
  immediate: true,
  load: () => import('./models.js'),
} satisfies Command
