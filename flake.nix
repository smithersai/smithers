{
  # The toolchain `.smithers/WORKSPACE.ts` declares, as one Nix closure.
  #
  # The workspace exports it as `environment = S.Nix.Environment({ flake })`
  # and hands it to the Microsandbox sandbox declaration, so a sandboxed
  # session plants this flake in its microVM and runs every command under
  # `nix develop` of it. `nix develop` at the root enters the same shell on a
  # host. `packages/repo-targets/contracts/check-toolchain-pins.mjs` holds the Node, pnpm,
  # Bun and jj releases below to `.node-version` and the workspace declaration,
  # so a pin here and a pin there cannot drift apart silently.
  #
  # Rust comes from `rust-toolchain.toml` through rust-overlay, so the crates
  # build with the same channel, profile, components, and targets rustup would
  # install. `flake.lock` pins nixpkgs and the overlay; regenerate it with
  # `nix flake update` and rebuild the wasm artifact when the Rust channel
  # moves (see rust-toolchain.toml).
  description = "smithers toolchain";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    rust-overlay = {
      url = "github:oxalica/rust-overlay";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs = { nixpkgs, rust-overlay, ... }:
    let
      # nixpkgs dropped x86_64-darwin; the Linux systems are what a
      # Microsandbox microVM and the hosted runners are.
      systems = [ "x86_64-linux" "aarch64-linux" "aarch64-darwin" ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system:
        f (import nixpkgs { inherit system; overlays = [ rust-overlay.overlays.default ]; }));
      # pnpm at exactly the version `.smithers/WORKSPACE.ts` and package.json
      # `packageManager` declare. nixpkgs carries a moving pnpm; a build tool
      # that asserts an exact version needs the tarball npm publishes, not a
      # channel's latest.
      pnpmPinned = pkgs: pkgs.stdenvNoCC.mkDerivation rec {
        pname = "pnpm";
        version = "11.25.0";
        src = pkgs.fetchurl {
          url = "https://registry.npmjs.org/pnpm/-/pnpm-${version}.tgz";
          hash = "sha256-M90HSPJ+eRbE8ci2lDRhmD40U7BrvaYxKmKAEwtIgeU=";
        };
        dontBuild = true;
        installPhase = ''
          mkdir -p $out/lib/pnpm $out/bin
          cp -r . $out/lib/pnpm
          chmod +x $out/lib/pnpm/bin/pnpm.cjs $out/lib/pnpm/bin/pnpx.cjs
          ln -s $out/lib/pnpm/bin/pnpm.cjs $out/bin/pnpm
          ln -s $out/lib/pnpm/bin/pnpx.cjs $out/bin/pnpx
        '';
      };
      # Node, Bun and jj at exactly the releases `.node-version` and
      # `.smithers/WORKSPACE.ts` declare, from the archives each project
      # publishes. nixpkgs carries one moving release of each, so a flake.lock
      # update and a pin here would keep breaking each other. The digests are
      # the ones the release pages list.
      nodeArchives = {
        x86_64-linux = { name = "linux-x64"; sha256 = "382e7f8a496c242fcfa2063d23d7904cb5b0629a6cb059e26548f047511e41ae"; };
        aarch64-linux = { name = "linux-arm64"; sha256 = "47740c479c839dec174bfffccda8207540211c4d33031759fa168472f2fa6420"; };
        aarch64-darwin = { name = "darwin-arm64"; sha256 = "6c0bb15defe2f5ce840456c1fbb47a9e53a5783ae6a6da0014b73bb81f0d2d20"; };
      };
      nodePinned = pkgs: let archive = nodeArchives.${pkgs.stdenv.hostPlatform.system}; in
        pkgs.stdenv.mkDerivation rec {
          pname = "nodejs";
          version = "26.15.1";
          src = pkgs.fetchurl {
            url = "https://nodejs.org/dist/v${version}/node-v${version}-${archive.name}.tar.xz";
            inherit (archive) sha256;
          };
          nativeBuildInputs = pkgs.lib.optional pkgs.stdenv.hostPlatform.isLinux pkgs.autoPatchelfHook;
          buildInputs = pkgs.lib.optional pkgs.stdenv.hostPlatform.isLinux pkgs.stdenv.cc.cc.lib;
          dontConfigure = true;
          dontBuild = true;
          dontStrip = true;
          installPhase = ''
            mkdir -p $out
            cp -r bin include lib share LICENSE $out/
            PATH=$out/bin:$PATH patchShebangs $out/bin $out/lib/node_modules
          '';
        };
      bunArchives = {
        x86_64-linux = { name = "linux-x64"; sha256 = "74c1c3bee7cd998500c8f969cd8972355ac6a07207e94a39eece1999b56ffabf"; };
        aarch64-linux = { name = "linux-aarch64"; sha256 = "580ce77533108dc6b10bec1721397e4f5aa44e909726da2451d483dfc5e581d6"; };
        aarch64-darwin = { name = "darwin-aarch64"; sha256 = "d8973ce835fa7867e5cc79afee6fc6f1ae0117aa4bd5fc2546fd00c512f71386"; };
      };
      bunPinned = pkgs: let archive = bunArchives.${pkgs.stdenv.hostPlatform.system}; in
        pkgs.stdenv.mkDerivation rec {
          pname = "bun";
          version = "1.4.1";
          src = pkgs.fetchurl {
            url = "https://github.com/oven-sh/bun/releases/download/bun-v${version}/bun-${archive.name}.zip";
            inherit (archive) sha256;
          };
          nativeBuildInputs = [ pkgs.unzip ] ++ pkgs.lib.optional pkgs.stdenv.hostPlatform.isLinux pkgs.autoPatchelfHook;
          dontConfigure = true;
          dontBuild = true;
          # Stripping drops the JavaScript a compiled Bun binary carries.
          dontStrip = true;
          installPhase = ''
            install -Dm755 bun $out/bin/bun
            ln -s bun $out/bin/bunx
          '';
        };
      jjArchives = {
        x86_64-linux = { name = "x86_64-unknown-linux-musl"; sha256 = "8da8d96e9c8696c21ad47847a63d533e249acb0449d9af0f0562b5ea7b024f04"; };
        aarch64-linux = { name = "aarch64-unknown-linux-musl"; sha256 = "15bbb0199adf57929d1e3cd90ae0b47356858cbe374814769815a1fb87d5ad1d"; };
        aarch64-darwin = { name = "aarch64-apple-darwin"; sha256 = "525ee96fd1eda1be925b3827a964c58a9f14bc2bae411bd7d8422fe1af40ea19"; };
      };
      jjPinned = pkgs: let archive = jjArchives.${pkgs.stdenv.hostPlatform.system}; in
        pkgs.stdenvNoCC.mkDerivation rec {
          pname = "jujutsu";
          version = "0.39.0";
          src = pkgs.fetchurl {
            url = "https://github.com/jj-vcs/jj/releases/download/v${version}/jj-v${version}-${archive.name}.tar.gz";
            inherit (archive) sha256;
          };
          sourceRoot = ".";
          dontConfigure = true;
          dontBuild = true;
          dontStrip = true;
          installPhase = "install -Dm755 jj $out/bin/jj";
        };
    in {
      lib = import ./nix { inherit nixpkgs systems nodePinned; };
      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShell {
          packages = [
            (nodePinned pkgs)
            (pnpmPinned pkgs)
            (bunPinned pkgs)
            (jjPinned pkgs)
            pkgs.ripgrep
            pkgs.git
            pkgs.cacert
            (pkgs.rust-bin.fromRustupToolchainFile ./rust-toolchain.toml)
          ];
        };
      });
    };
}
