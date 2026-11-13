# szmelc cc-engine

The Claude-Code-engine based terminal coding agent of szmelc code, rebranded
and decoupled from Anthropic's remote release gates. **This is a local, private
build of a leaked Anthropic source snapshot (UNLICENSED upstream) — do not
redistribute.** See [`docs/SZMELC-FUSE.md`](../docs/SZMELC-FUSE.md) in the
repository root for the full story: fusion architecture, the stub layer that
repairs the incomplete snapshot, the szmelc-router bridge, and licensing.

Quick start from the repository root:

```bash
bun install --cwd cc-engine    # or: cd cc-engine && bun install
szmelc --version               # 2.0.0 (szmelc code)
szmelc --with-router --model ollama/<model> -p "say hi"
szmelc --pi                    # the pi-based engine instead
```

Run from this directory during development:

```bash
bun --preload ./scripts/bun-plugin-shims.ts --preload ./src/shims/macro.ts \
    src/entrypoints/cli.tsx [args...]
```

- `scripts/generate-szmelc-stubs.mjs` regenerates the repair stubs (also
  wired as `postinstall`); manifest: `scripts/szmelc-stub-manifest.json`.
- `scripts/build-bundle.ts` exists for producing a standalone `cli.js` via
  esbuild, but many subsystems referenced by the bundle are stubbed; prefer
  the direct-run mode above.
