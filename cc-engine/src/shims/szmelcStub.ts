// src/shims/szmelcStub.ts
//
// Runtime black-hole stub for modules that are absent from the leaked
// szmelc code source snapshot. Importing a stubbed module is safe; calling
// or dereferencing any of its exports yields another black-hole proxy, so
// the boot path survives missing subsystems instead of crashing. Set
// SZMELC_CC_STUB_DEBUG=1 to log every stub access to stderr; accesses are
// always appended to ~/.cache/szmelc-code/cc-stub-usage.log (first use per symbol).

import { appendFileSync, mkdirSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

const seen = new Set<string>()
const DEBUG = process.env.SZMELC_CC_STUB_DEBUG === '1'

function usageLog(origin: string, what: string, kind: string): void {
  const key = `${origin}:${what}:${kind}`
  if (seen.has(key)) return
  seen.add(key)
  const line = `[szmelc-code stub] ${kind} ${origin}#${what}`
  if (DEBUG) {
    // eslint-disable-next-line no-console
    console.error(line)
  }
  try {
    const dir = join(homedir(), '.cache', 'szmelc-code')
    mkdirSync(dir, { recursive: true })
    appendFileSync(join(dir, 'cc-stub-usage.log'), `${line}\n`)
  } catch {
    /* best effort */
  }
}

function makeStub(origin: string, name: string): any {
  const fn = function stub() {
    usageLog(origin, name, 'call')
    return blackhole
  }
  // `new Stub()` / `class X extends Stub` support
  const constructed = function stubConstructor(this: any) {
    usageLog(origin, name, 'construct')
    return Object.create(fn)
  }
  const proxy = new Proxy(fn, {
    get(_t, prop) {
      if (prop === 'then' || prop === 'catch' || prop === 'finally') {
        // not a thenable: `await stub` resolves to the stub itself
        return undefined
      }
      if (prop === Symbol.toPrimitive) {
        return (_hint: string) => `[szmelc-code stub ${origin}#${name}]`
      }
      if (prop === 'toString' || prop === 'toLocaleString') {
        return () => `[szmelc-code stub ${origin}#${name}]`
      }
      if (prop === 'valueOf') {
        return () => 0
      }
      if (prop === Symbol.iterator) {
        return function* iter() {
          /* empty iterable */
        }
      }
      if (prop === 'length' || prop === 'size') return 0
      if (prop === 'name') return name
      if (prop === 'toJSON') return undefined
      if (prop === 'bind') return () => makeStub(origin, `${name}.bind`)
      if (prop === 'call' || prop === 'apply') {
        return () => {
          usageLog(origin, name, 'call')
          return blackhole
        }
      }
      if (prop === 'prototype') return constructed
      usageLog(origin, name, `get:${String(prop)}`)
      return blackhole
    },
    apply() {
      usageLog(origin, name, 'call')
      return blackhole
    },
    construct() {
      usageLog(origin, name, 'construct')
      return Object.create(constructed)
    },
    has() {
      return true
    },
    set() {
      return true
    },
    ownKeys() {
      return []
    },
  })
  return proxy
}

const blackhole = makeStub('(blackhole)', 'any')

export function __szmelcStub(origin: string, name: string): any {
  return makeStub(origin, name)
}

export default __szmelcStub
