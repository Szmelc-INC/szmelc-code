// scripts/generate-szmelc-stubs.mjs
//
// The leaked Claude Code source snapshot is incomplete: 180+ modules that the
// shipped files import do not exist in the tree. This script scans every
// import in src/, finds modules that cannot be resolved, and generates stub
// files so the module graph loads. Every exported symbol of a missing module
// is emitted twice: as a type (`export type X = any`) and as a runtime
// black-hole value (`export const X = __szmelcStub(...)`), so both type-only
// and value imports resolve. Stubs never throw at import time; calling or
// dereferencing them yields another black-hole proxy (see src/shims/szmelcStub.ts).
//
// Output:
//   - stub files at the exact missing paths (assets get placeholder content)
//   - src/shims/pkg-stubs/<pkg>.ts stubs for internal-only bare packages
//   - scripts/szmelc-stub-manifest.json (list of every stub + importers)
//
// Re-run after pulling upstream changes:  bun scripts/generate-szmelc-stubs.mjs

import * as fs from 'fs'
import * as path from 'path'

const ROOT = path.resolve(import.meta.dir, '..')
const SRC = path.join(ROOT, 'src')
const DRY = process.argv.includes('--dry-run')

// ── import scanning ─────────────────────────────────────────────────────────

const IMPORT_RE =
  /(?:^|[\s;}])import\s+(?:type\s+)?((?:\{[^{}]*\}|[^{}"';])*?)\s*from\s*["']([^"']+)["']|(?:^|[\s;])export\s*(?:\*|\{[^}]*\}|type\s*\{[^}]*\})\s*(?:as\s+\w+\s+)?from\s*["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)|require\s*\(\s*["']([^"']+)["']\s*\)|(?:^|[\s;}])import\s*["']([^"']+)["']/g

function scanFile(file, imports) {
  const text = fs.readFileSync(file, 'utf8')
  // strip line comments to reduce false matches; keep block structure
  const code = text.replace(/^\s*\/\/.*$/gm, '')
  for (const m of code.matchAll(IMPORT_RE)) {
    const clause = m[1]
    const spec = m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6]
    if (!spec) continue
    const named = new Set()
    let hasDefault = false
    let hasNamespace = false
    if (clause) {
      if (/^\*\s+as\s+/.test(clause.trim())) hasNamespace = true
      const br = clause.match(/\{([\s\S]*?)\}/)
      if (br) {
        for (let part of br[1].split(',')) {
          part = part.trim()
          if (!part) continue
          part = part.replace(/^type\s+/, '')
          const name = part.split(/\s+as\s+/)[0].trim()
          // "type X" inline type imports may not exist at runtime; still emit for both
          if (name) named.add(name)
        }
      }
      const pre = clause.replace(/\{[\s\S]*?\}/, '').trim()
      if (pre) {
        // "D, { a }" or "D" or "* as ns"
        if (/^\*\s+as\s+/.test(pre)) hasNamespace = true
        else for (const p of pre.split(',')) if (p.trim()) hasDefault = true
      }
      if (/^\*\s*as\s+\w+$/.test(clause.trim())) hasDefault = false
    }
    imports.push({ file, spec, clause: clause || '', named, hasDefault, hasNamespace, dynamic: !!(m[4] || m[5]) })
  }
}

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p)
  }
}

// resolve like bun/esbuild: as-is, strip .js → .ts/.tsx, dir index
function resolvesSpec(fromDir, spec) {
  const base = path.resolve(fromDir, spec)
  const bases = [base]
  if (/\.(js|jsx)$/.test(base)) bases.push(base.replace(/\.(js|jsx)$/, ''))
  for (const b of bases) {
    for (const ext of ['', '.ts', '.tsx', '.js', '.jsx', '.json', '.md', '.txt']) {
      const c = b + ext
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return true
    }
    for (const ext of ['.ts', '.tsx', '.js']) {
      const c = path.join(b, 'index' + ext)
      if (fs.existsSync(c)) return true
    }
  }
  return false
}

// ── main ────────────────────────────────────────────────────────────────────

const files = []
walk(SRC, files)
const allImports = []
for (const f of files) scanFile(f, allImports)

// missing relative targets
const missing = new Map() // absPath(normalized) -> { named:Set, default, namespace, dynamic, importers:Set }
const bareInternal = new Map() // pkg -> {...same}
const INTERNAL_PKGS = new Set([
  '@anthropic-ai/sandbox-runtime',
  'audio-capture-napi',
  'color-diff-napi',
  'image-processor-napi',
  'modifiers-napi',
  'url-handler-napi',
  'audio-capture.node',
])

for (const imp of allImports) {
  const { spec, file } = imp
  if (spec.startsWith('.') || spec.startsWith('src/') || spec.startsWith('/')) {
    const fromDir = spec.startsWith('.') ? path.dirname(file) : SRC
    if (resolvesSpec(fromDir, spec)) continue
    const norm = path.relative(ROOT, path.resolve(fromDir, spec)).replace(/\.(js|jsx)$/, '')
    const key = norm
    if (!missing.has(key)) missing.set(key, { named: new Set(), hasDefault: false, hasNamespace: false, dynamic: false, importers: new Set() })
    const rec = missing.get(key)
    imp.named.forEach((n) => rec.named.add(n))
    rec.hasDefault ||= imp.hasDefault
    rec.hasNamespace ||= imp.hasNamespace
    rec.dynamic ||= imp.dynamic
    rec.importers.add(path.relative(ROOT, file))
  } else if (spec.startsWith('@ant/')) {
    const pkg = spec.split('/').slice(0, 2).join('/')
    if (!bareInternal.has(pkg)) bareInternal.set(pkg, { named: new Set(), hasDefault: false, hasNamespace: false, importers: new Set() })
    const rec = bareInternal.get(pkg)
    imp.named.forEach((n) => rec.named.add(n))
    rec.hasDefault ||= imp.hasDefault
    rec.hasNamespace ||= imp.hasNamespace
    rec.importers.add(path.relative(ROOT, file))
  } else if (INTERNAL_PKGS.has(spec)) {
    if (!bareInternal.has(spec)) bareInternal.set(spec, { named: new Set(), hasDefault: false, hasNamespace: false, importers: new Set() })
    const rec = bareInternal.get(spec)
    imp.named.forEach((n) => rec.named.add(n))
    rec.hasDefault ||= imp.hasDefault
    rec.hasNamespace ||= imp.hasNamespace
    rec.importers.add(path.relative(ROOT, file))
  }
}

const manifest = { generatedBy: 'scripts/generate-szmelc-stubs.mjs', note: 'Modules absent from the leaked snapshot, stubbed so the module graph loads. See docs/SZMELC-FUSE.md.', modules: {}, packages: {} }

function assetStub(rel) {
  if (rel.endsWith('.md')) {
    return `<!-- szmelc stub: the original asset was absent from the leaked source snapshot. -->\n\nThis bundled document is not available in the szmelc cc-engine build.\n`
  }
  if (rel.endsWith('.txt')) return `szmelc stub: the original prompt text was absent from the leaked source snapshot.\n`
  return ''
}

function moduleStub(rel, rec, stubImport) {
  const lines = []
  lines.push(`// szmelc stub — GENERATED by scripts/generate-szmelc-stubs.mjs`)
  lines.push(`// "${rel}" is referenced by ${rec.importers.size} file(s) but was absent from the`)
  lines.push(`// leaked source snapshot. Every symbol below is a black-hole stub:`)
  lines.push(`// importing it is safe; calling or dereferencing it yields another stub.`)
  lines.push(`import { __szmelcStub } from '${stubImport}'`)
  lines.push(``)
  const syms = [...rec.named].sort()
  for (const s of syms) {
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(s)) continue
    lines.push(`export const ${s} = __szmelcStub(${JSON.stringify(rel)}, ${JSON.stringify(s)}) as any`)
    lines.push(`export type ${s} = any`)
  }
  if (rec.hasDefault) {
    lines.push(`export default __szmelcStub(${JSON.stringify(rel)}, 'default') as any`)
  }
  if (rec.hasNamespace && syms.length === 0 && !rec.hasDefault) {
    lines.push(`const _ns = __szmelcStub(${JSON.stringify(rel)}, 'namespace') as any`)
    lines.push(`export default _ns`)
  }
  if (syms.length === 0 && !rec.hasDefault && !rec.hasNamespace) {
    // dynamic import target with unknown shape
    lines.push(`const _dyn = __szmelcStub(${JSON.stringify(rel)}, 'module') as any`)
    lines.push(`export default _dyn`)
  }
  lines.push(``)
  return lines.join('\n')
}

let created = 0
if (!DRY) {
  for (const [rel, rec] of [...missing.entries()].sort()) {
    // pick a concrete file path: keep extension for assets, else .ts
    let target
    if (/\.(md|txt)$/.test(rel)) target = rel
    else if (/\.(ts|tsx)$/.test(rel)) target = rel
    else target = rel + '.ts'
    const abs = path.join(ROOT, target)
    if (fs.existsSync(abs)) continue // never overwrite real files
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    let stubImport = path.relative(path.dirname(abs), path.join(SRC, 'shims', 'szmelcStub.js')).replace(/\\/g, '/')
    if (!stubImport.startsWith('.')) stubImport = './' + stubImport
    const body = /\.(md|txt)$/.test(target) ? assetStub(target) : moduleStub(rel, rec, stubImport.replace(/\\/g, '/'))
    fs.writeFileSync(abs, body)
    manifest.modules[target] = { importers: [...rec.importers].sort(), symbols: [...rec.named].sort(), hasDefault: rec.hasDefault }
    created++
  }

  // package stubs — emitted twice: TS source under src/shims/pkg-stubs (for
  // typecheck/readability) and a real node_modules package (because Bun's
  // runtime resolver does not consult preload onResolve for bare specifiers).
  const pkgDir = path.join(SRC, 'shims', 'pkg-stubs')
  fs.mkdirSync(pkgDir, { recursive: true })
  for (const [pkg, rec] of [...bareInternal.entries()].sort()) {
    const safe = pkg.replace(/[^a-zA-Z0-9_-]/g, '_')
    const abs = path.join(pkgDir, safe + '.ts')
    const rel = `src/shims/pkg-stubs/${safe}.ts`
    fs.writeFileSync(abs, moduleStub(pkg, rec, '../szmelcStub.js'))
    manifest.packages[pkg] = { stub: rel, importers: [...rec.importers].sort(), symbols: [...rec.named].sort() }
    created++

    // node_modules package stub so every resolver (bun/node/esbuild) finds it
    const scopeDir = pkg.startsWith('@')
      ? path.join(ROOT, 'node_modules', ...pkg.split('/').slice(0, 2))
      : path.join(ROOT, 'node_modules', pkg)
    fs.mkdirSync(scopeDir, { recursive: true })
    const jsName = pkg.startsWith('@') ? pkg.split('/')[1] : 'index'
    const body = [
      `// szmelc node_modules stub for "${pkg}" — GENERATED by scripts/generate-szmelc-stubs.mjs`,
      `// The real package is unavailable (Anthropic-internal or native-only).`,
      `import { __szmelcStub } from ${JSON.stringify(path.relative(scopeDir, path.join(SRC, 'shims', 'szmelcStub.ts')).replace(/\\/g, '/').replace(/\.ts$/, '.js'))}`,
      ``,
      `const module = __szmelcStub(${JSON.stringify(pkg)}, 'module')`,
      `export default module`,
      `export const __szmelcPkg = ${JSON.stringify(pkg)}`,
      // named exports harvested from import sites
      ...[...rec.named].filter((s) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(s)).sort().flatMap((s) => [`export const ${s} = __szmelcStub(${JSON.stringify(pkg)}, ${JSON.stringify(s)})`]),
      ``,
    ].join('\n')
    fs.writeFileSync(path.join(scopeDir, `${jsName}.js`), body)
    fs.writeFileSync(
      path.join(scopeDir, 'package.json'),
      JSON.stringify(
        {
          name: pkg,
          version: '0.0.0-szmelc-stub',
          description: `szmelc stub: "${pkg}" is unavailable in the leaked snapshot; calling any export yields a black-hole stub. See docs/SZMELC-FUSE.md.`,
          main: `./${jsName}.js`,
          type: 'module',
          license: 'UNLICENSED',
          szmelcStub: true,
        },
        null,
        2,
      ) + '\n',
    )
  }

  fs.writeFileSync(path.join(ROOT, 'scripts', 'szmelc-stub-manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
}
console.log(`missing relative modules: ${missing.size}`)
console.log(`internal bare packages: ${bareInternal.size}`)
console.log(`stub files written: ${created}${DRY ? ' (dry-run)' : ''}`)
