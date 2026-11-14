# Maintainer: serainox420 <serainox@gmail.com>
#
# szmelc code — the fused harness: CC engine (Claude-Code-derived, rebranded),
# pi-based engine (profiles, local-first models) and the vendored
# szmelc-router gateway, wired together by bin/szmelc.
#
# This is a *git-checkout* package: it installs the source tree and runs the
# engines from it (neither engine has a build step). The vendored
# szmelc-router is the only compiled artifact. Note: the source repository is
# private; the URL below works for collaborators with GitHub credentials.
pkgname=szmelc-code-git
pkgver=r0
pkgrel=1
pkgdesc="szmelc code — fused terminal coding harness: CC engine + pi engine + szmelc-router gateway (OpenAI/Anthropic compatible)"
arch=('x86_64' 'aarch64')
url="https://github.com/sernik77/szmelc-code"
license=('MIT')
depends=('nodejs>=22.19' 'bun' 'curl')
makedepends=('git' 'npm' 'go>=2:1.27')
optdepends=('ollama: local models'
            'docker: zero-key router sidecar stack')
provides=('szmelc')
conflicts=('szmelc')
source=("${pkgname}::git+${url}.git")
sha256sums=('SKIP')

pkgver() {
  cd "${pkgname}"
  local desc
  if desc="$(git describe --long --tags --abbrev=7 2>/dev/null)"; then
    printf "%s" "${desc}" | sed 's/^v//;s/-\(rc\|beta\|alpha\)/\1/;s/\([^-]*-g\)/r\1/;s/-/./g'
  else
    printf "r%s.%s" "$(git rev-list --count HEAD)" "$(git rev-parse --short=7 HEAD)"
  fi
}

prepare() {
  cd "${pkgname}"
  # pi engine: deps + model catalog (git-ignored data the engine needs).
  npm install --ignore-scripts
  npm run hydrate:model-data
  # CC engine: deps; then regenerate the stub layer explicitly (bun may
  # block lifecycle scripts) — scripts/generate-szmelc-stubs.mjs repairs
  # the modules absent from the leaked snapshot.
  (cd cc-engine && bun install && bun run postinstall)
}

build() {
  cd "${pkgname}/szmelc-router"
  # Vendored szmelc-router (Go): one binary, statically linked.
  export GOPATH="${srcdir}/gopath"
  export CGO_ENABLED=0
  export GOFLAGS="-buildmode=pie -trimpath -mod=readonly -modcacherw"
  local commit date
  commit="$(git rev-parse --short=7 HEAD)"
  date="$(date -u -d "@${SOURCE_DATE_EPOCH:-$(date +%s)}" +%Y-%m-%dT%H:%M:%SZ)"
  go build -o ../bin/szmelc-router \
    -ldflags "-s -w -X 'main.version=${pkgver}' -X 'main.commit=${commit}' -X 'main.date=${date}'" \
    ./cmd/szmelc-router
  cd ..
  mkdir -p completions
  ./bin/szmelc-router completion bash > completions/szmelc.bash
  ./bin/szmelc-router completion zsh  > completions/_szmelc-router
  ./bin/szmelc-router completion fish > completions/szmelc-router.fish
}

check() {
  cd "${pkgname}"
  export PATH="$(dirname "$(command -v bun)"):$PATH"
  bash -n bin/szmelc
  # CC engine boots and reports the szmelc identity (absolute preloads:
  # bun resolves relative ones against the entry file's package root).
  bun --preload "$PWD/cc-engine/scripts/bun-plugin-shims.ts" \
      --preload "$PWD/cc-engine/src/shims/macro.ts" \
      cc-engine/src/entrypoints/cli.tsx --version
  # pi engine answers with its own version.
  ./bin/szmelc --pi --version >/dev/null
  # Router: fast subset of the Go test suite (full suite lives upstream).
  export GOPATH="${srcdir}/gopath"
  (cd szmelc-router && go test ./internal/config/ ./internal/server/ -run 'TestMessages|TestConfig')
}

package() {
  cd "${pkgname}"
  # Install the checkout (the engines run from source by design).
  local dest="${pkgdir}/usr/lib/szmelc-code"
  install -d "${dest}" "${pkgdir}/usr/bin" "${pkgdir}/usr/share/licenses/${pkgname}"
  cp -a --no-preserve=ownership \
      bin cc-engine packages szmelc-router \
      package.json package-lock.json tsconfig.json tsconfig.base.json \
      biome.json vitest.base.ts scripts flake.nix flake.lock nix \
      README.md SZMELC.md LICENSE docs AGENTS.md SECURITY.md CONTRIBUTING.md \
      "${dest}/"
  # Drop heavyweight dev noise from the packaged tree.
  find "${dest}/cc-engine" -name node_modules -prune -exec rm -rf {} + 2>/dev/null || true

  # Launcher + prebuilt router on PATH. bin/szmelc resolves symlinks, so the
  # dispatcher finds ROOT=/usr/lib/szmelc-code through the symlink.
  ln -s /usr/lib/szmelc-code/bin/szmelc "${pkgdir}/usr/bin/szmelc"
  ln -s /usr/lib/szmelc-code/bin/szmelc-router "${pkgdir}/usr/bin/szmelc-router"

  install -Dm644 completions/szmelc.bash "${pkgdir}/usr/share/bash-completion/completions/szmelc-router"
  install -Dm644 completions/_szmelc-router "${pkgdir}/usr/share/zsh/site-functions/_szmelc-router"
  install -Dm644 completions/szmelc-router.fish "${pkgdir}/usr/share/fish/vendor_completions.d/szmelc-router.fish"
  install -Dm644 LICENSE "${pkgdir}/usr/share/licenses/${pkgname}/LICENSE"
  install -d "${pkgdir}/usr/share/doc/${pkgname}"
  install -Dm644 README.md SZMELC.md docs/SZMELC-FUSE.md docs/AMALGAM.md -t "${pkgdir}/usr/share/doc/${pkgname}"
}
