# Maintainer: sernik77 <serainox@gmail.com>
#
# szmelc code — the pi-based terminal coding harness (profiles, local-first
# models, WRAPI web AIs as models) plus the vendored szmelc-router gateway,
# wired together by bin/szmelc-code. The Claude-Code-derived CC engine stays
# optional: it is NOT shipped (since 2.3.0 the pi engine is the default) — a
# full git checkout of the repo can still run it via `szmelc-code --cc`.
#
# This is a *source* package: it installs the tree WITH its dependencies and
# runs the engine from it (no build step for pi; the dispatcher also
# self-prepares dependencies on first run when a tree has none). The
# vendored szmelc-router is the only compiled artifact. The version comes
# from the v* release tags, like the rest of the Szmelc family.
pkgname=szmelc-code
pkgver=2.6.0
pkgrel=1
pkgdesc="szmelc code — terminal coding harness: pi engine (profiles, local models, WRAPI web AIs) + szmelc-router gateway (OpenAI/Anthropic compatible)"
arch=('x86_64' 'aarch64')
url="https://github.com/Szmelc-INC/szmelc-code"
license=('MIT')
depends=('nodejs>=22.19' 'curl')
makedepends=('git' 'npm' 'go>=2:1.27')
optdepends=('ollama: local models'
            'docker: zero-key router sidecar stack')
# The vendored router ships the same files as the standalone szmelc-router
# package (binary, completions, launcher, icons), so only one can be installed.
provides=('szmelc-code' 'szmelc-router')
conflicts=('szmelc-code-git' 'szmelc-router')
# The pre-rename package: a plain -Syu swaps it for this one, no questions.
replaces=('szmelc-code-git')
source=("${pkgname}::git+${url}.git#branch=main")
sha256sums=('SKIP')

pkgver() {
  cd "${pkgname}"
  # 2.2.1, or 2.2.1.r5.gabcdef1 when main is past the tag.
  git describe --long --tags --abbrev=7 --match 'v[0-9]*' |
    sed -E 's/^v//; s/-([0-9]+)-g([0-9a-f]+)$/.r\1.\2/; s/\.r0\.[0-9a-f]+$//; s/-//g'
}

prepare() {
  cd "${pkgname}"
  # pi engine: deps + model catalog (git-ignored data the engine needs).
  npm install --ignore-scripts
  npm run hydrate:model-data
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
  bash -n bin/szmelc-code
  # pi engine answers with its own version (and it is the default engine now:
  # no --pi flag needed).
  ./bin/szmelc-code --version >/dev/null
  # The CC engine is not shipped: asking for it must fail with guidance, not crash.
  # The git checkout still carries cc-engine/, so hide it to mimic the package.
  mv cc-engine "${srcdir}/cc-engine.hidden"
  local cc_rc=0
  ./bin/szmelc-code --cc --version >/dev/null 2>&1 || cc_rc=$?
  mv "${srcdir}/cc-engine.hidden" cc-engine
  [ "$cc_rc" -ne 0 ] || { echo "--cc unexpectedly succeeded"; return 1; }
  # Router: fast subset of the Go test suite (full suite lives upstream).
  export GOPATH="${srcdir}/gopath"
  (cd szmelc-router && go test ./internal/config/ ./internal/server/ -run 'TestMessages|TestConfig')
}

package() {
  cd "${pkgname}"
  # Install the checkout (the engine runs from source by design) — WITH its
  # installed dependencies. The pi engine resolves every import (workspace
  # packages, node_modules) at runtime; without them the installed tree
  # cannot even boot (Cannot find module …). The workspaces symlinks in
  # root node_modules stay relative, so the copy keeps resolving inside
  # /usr/lib/szmelc-code. cc-engine is deliberately NOT shipped: the
  # dispatcher treats its absence as "optional engine not installed".
  local dest="${pkgdir}/usr/lib/szmelc-code"
  install -d "${dest}" "${pkgdir}/usr/bin" "${pkgdir}/usr/share/licenses/${pkgname}"
  cp -a --no-preserve=ownership \
      bin packages szmelc-router node_modules \
      package.json package-lock.json tsconfig.json tsconfig.base.json \
      biome.json vitest.base.ts scripts flake.nix flake.lock nix \
      README.md SZMELC.md LICENSE docs AGENTS.md SECURITY.md CONTRIBUTING.md \
      "${dest}/"

  # Launcher + prebuilt router on PATH. bin/szmelc-code resolves symlinks, so
  # the dispatcher finds ROOT=/usr/lib/szmelc-code through the symlink.
  ln -s /usr/lib/szmelc-code/bin/szmelc-code "${pkgdir}/usr/bin/szmelc-code"
  ln -s /usr/lib/szmelc-code/bin/szmelc-router "${pkgdir}/usr/bin/szmelc-router"

  # Menu launchers + icons. Same names as the launchers Szmelc Core writes per
  # user (szmelc launcher create), so those override these: no duplicates.
  local hicolor="${pkgdir}/usr/share/icons/hicolor" id s
  for id in szmelc-szmelc-code szmelc-szmelc-router; do
    install -Dm644 "packaging/desktop/${id}.desktop" "${pkgdir}/usr/share/applications/${id}.desktop"
    install -Dm644 "packaging/desktop/${id}.svg" "${hicolor}/scalable/apps/${id}.svg"
    for s in 32 64 128 256; do
      install -Dm644 "packaging/desktop/${id}-${s}.png" "${hicolor}/${s}x${s}/apps/${id}.png"
    done
  done

  install -Dm644 completions/szmelc.bash "${pkgdir}/usr/share/bash-completion/completions/szmelc-router"
  install -Dm644 completions/_szmelc-router "${pkgdir}/usr/share/zsh/site-functions/_szmelc-router"
  install -Dm644 completions/szmelc-router.fish "${pkgdir}/usr/share/fish/vendor_completions.d/szmelc-router.fish"
  install -Dm644 LICENSE "${pkgdir}/usr/share/licenses/${pkgname}/LICENSE"
  install -d "${pkgdir}/usr/share/doc/${pkgname}"
  install -Dm644 README.md SZMELC.md docs/SZMELC-FUSE.md docs/AMALGAM.md -t "${pkgdir}/usr/share/doc/${pkgname}"
}
