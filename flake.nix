{
  description = "szmelc code — fused terminal coding harness: CC engine + pi engine + vendored szmelc-router";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

    # nixpkgs unstable no longer supports Intel macOS. Keep using the final
    # Darwin branch that does so for pi's x86_64-darwin package.
    nixpkgs-darwin-x64.url = "github:NixOS/nixpkgs/nixpkgs-26.05-darwin";

  };

  outputs =
    {
      self,
      nixpkgs,
      nixpkgs-darwin-x64,
    }:
    let
      systems = [
        "aarch64-darwin"
        "aarch64-linux"
        "x86_64-darwin"
        "x86_64-linux"
      ];
      forAllSystems = nixpkgs.lib.genAttrs systems;
      nixpkgsFor = system: if system == "x86_64-darwin" then nixpkgs-darwin-x64 else nixpkgs;
      pkgsFor = system: import (nixpkgsFor system) { inherit system; };
      packageFor =
        system:
        let
          pkgs = pkgsFor system;
        in
        pkgs.callPackage ./nix/package.nix { source = self; };
      routerFor =
        system:
        let
          pkgs = pkgsFor system;
        in
        pkgs.callPackage ./nix/router.nix { source = self; };

      # szmelc-cc (the Claude-Code-derived engine) runs from source with Bun
      # and regenerates its stub layer on install (`bun install --cwd
      # cc-engine`, see docs/SZMELC-FUSE.md). A hermetic Nix build would need
      # a Bun dependency lock (bun2nix); until then the dispatcher + engine
      # run from the checkout, and `nix build .#szmelc-router` + `. #szmelc-code`
      # cover the compiled and npm-hermetic parts.
    in
    {
      packages = forAllSystems (system: {
        default = packageFor system;
        szmelc-code = packageFor system;
        szmelc-router = routerFor system;
      });

      apps = forAllSystems (system: {
        default = {
          type = "app";
          program = "${self.packages.${system}.default}/bin/szmelc-code";
          meta.description = "szmelc code coding agent (pi engine)";
        };
        szmelc-code = self.apps.${system}.default;
        szmelc-router = {
          type = "app";
          program = "${self.packages.${system}.szmelc-router}/bin/szmelc-router";
          meta.description = "szmelc-router gateway (OpenAI/Anthropic compatible)";
        };
      });

      overlays.default = final: _previous: {
        szmelc-code = final.callPackage ./nix/package.nix { source = self; };
        szmelc-router = final.callPackage ./nix/router.nix { source = self; };
      };
    };
}
