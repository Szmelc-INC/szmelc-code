# szmelc-router (vendored at ../szmelc-router) — Go gateway exposing
# OpenAI-compatible and Anthropic-compatible endpoints in front of free-tier,
# keyless and local model sources. Pattern follows the upstream repo's own
# flake (github.com/Szmelc-INC/szmelc-router).

{
  buildGoModule,
  installShellFiles,
  lib,
  source,
}:

buildGoModule {
  pname = "szmelc-router";
  version = "1.0.0-rc1-${source.shortRev or source.dirtyShortRev or "dirty"}";

  # The vendored copy lives in szmelc-router/; only that subtree is needed.
  src = source + "/szmelc-router";

  # Hash of the Go module dependency tree (go.sum). Update when the vendored
  # router's dependencies change — `nix build .#szmelc-router` prints the
  # expected hash on a mismatch.
  vendorHash = "sha256-OFlGk8sk3AiDGLmKTJtAn3P/0zx2KiV40ThmI4b/zPE=";

  subPackages = [ "cmd/szmelc-router" ];
  env.CGO_ENABLED = "0";
  ldflags = [
    "-s"
    "-w"
    "-X main.version=${source.shortRev or "dirty"}"
    "-X main.commit=${source.shortRev or "dirty"}"
  ];

  nativeBuildInputs = [ installShellFiles ];

  # Tests use loopback httptest servers and temp dirs only; keep the check
  # scoped to the fast, hermetic packages (the full suite lives upstream).
  doCheck = true;
  preCheck = ''
    export HOME=$TMPDIR
  '';
  checkFlags = [
    "-run"
    "TestMessages|TestConfig|TestLedger|TestObservability"
  ];

  postInstall = ''
    installShellCompletion --cmd szmelc-router \
      --bash <($out/bin/szmelc-router completion bash) \
      --zsh  <($out/bin/szmelc-router completion zsh) \
      --fish <($out/bin/szmelc-router completion fish)
    install -Dm644 LICENSE -t $out/share/licenses/szmelc-router
    install -Dm644 ${source}/packaging/desktop/szmelc-szmelc-router.desktop -t $out/share/applications
    install -Dm644 ${source}/packaging/desktop/szmelc-szmelc-router.svg -t $out/share/icons/hicolor/scalable/apps
    for s in 32 64 128 256; do
      install -Dm644 ${source}/packaging/desktop/szmelc-szmelc-router-$s.png $out/share/icons/hicolor/''${s}x$s/apps/szmelc-szmelc-router.png
    done
  '';

  meta = with lib; {
    description = "szmelc-router gateway: OpenAI- and Anthropic-compatible endpoints over free-tier, keyless and local model sources";
    homepage = "https://github.com/Szmelc-INC/szmelc-router";
    license = licenses.mit;
    mainProgram = "szmelc-router";
    platforms = platforms.unix;
  };
}
