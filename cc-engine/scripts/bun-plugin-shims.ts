// scripts/bun-plugin-shims.ts
// Bun preload plugin — intercepts `bun:bundle` imports at runtime and
// resolves them to our local shim so the CLI can run without the production
// Bun bundler pass. Also routes Anthropic-internal / native bare packages
// that are absent from the leaked snapshot to generated stub modules under
// src/shims/pkg-stubs/ (see scripts/generate-szmelc-stubs.mjs).

import { plugin } from 'bun'
import { existsSync } from 'fs'
import { resolve } from 'path'

// Mirror of INTERNAL_PKGS in scripts/generate-szmelc-stubs.mjs.
const STUBBED_PACKAGES = new Set([
  '@anthropic-ai/sandbox-runtime',
  '@anthropic-ai/claude-agent-sdk',
  'audio-capture-napi',
  'color-diff-napi',
  'image-processor-napi',
  'modifiers-napi',
  'url-handler-napi',
])

function stubFor(spec: string): string | undefined {
  let pkgKey: string
  if (STUBBED_PACKAGES.has(spec)) {
    pkgKey = spec
  } else if (spec.startsWith('@ant/')) {
    pkgKey = spec.split('/').slice(0, 2).join('/')
  } else {
    return undefined
  }
  const safe = pkgKey.replace(/[^a-zA-Z0-9_-]/g, '_')
  const stubPath = resolve(import.meta.dir, '../src/shims/pkg-stubs', `${safe}.ts`)
  return existsSync(stubPath) ? stubPath : undefined
}

plugin({
  name: 'bun-bundle-shim',
  setup(build) {
    const shimPath = resolve(import.meta.dir, '../src/shims/bun-bundle.ts')

    build.onResolve({ filter: /^bun:bundle$/ }, () => ({
      path: shimPath,
    }))

    build.onResolve(
      { filter: /^@ant\/|^@anthropic-ai\/sandbox-runtime$|^audio-capture-napi$|^color-diff-napi$|^image-processor-napi$|^modifiers-napi$|^url-handler-napi$/ },
      (args) => {
        const stub = stubFor(args.path)
        return stub ? { path: stub } : undefined
      },
    )
  },
})
