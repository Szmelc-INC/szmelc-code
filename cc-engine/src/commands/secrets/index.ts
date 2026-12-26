import type { Command } from '../../commands.js'

export default {
  type: 'local-jsx',
  name: 'secrets',
  description:
    'Find API keys/secrets in your environment and manage them — masked previews, import into the szmelc-code secret store, attach to szmelc-router',
  argumentHint: '',
  immediate: true,
  load: () => import('./secrets.js'),
} satisfies Command
