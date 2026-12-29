import { describe, expect, it } from "vitest"
import { readSetup } from "../../src/inventory/Setup.vibe"

const uses = "cachix/install-nix-action@v20"
const rejected = { tools: [], problem: expect.any(String) }

describe("readSetup for Nix", () => {
  it("reads every supported major release without inventing a Nix version", () => {
    for (let major = 20; major <= 99; major++) {
      for (const inputs of [undefined, {}]) {
        expect(readSetup(`cachix/install-nix-action@v${major}`, inputs)).toEqual({ tools: [{ name: "nix" }] })
      }
    }
    expect(readSetup("Cachix/Install-Nix-Action@v27", {})).toEqual({ tools: [{ name: "nix" }] })
  })

  it("accepts full hexadecimal commit pins", () => {
    for (const pin of ["a1".repeat(20), "AB".repeat(20)]) {
      expect(readSetup(`cachix/install-nix-action@${pin}`, undefined)).toEqual({ tools: [{ name: "nix" }] })
    }
  })

  it("fails closed on unsupported, ambiguous and executable refs", () => {
    for (
      const ref of [
        "",
        "v19",
        "v100",
        "v020",
        "V20",
        "v20.0.0",
        "v20-beta",
        "main",
        "latest",
        "a".repeat(39),
        "a".repeat(41),
        "g".repeat(40),
        "v20@v21",
        "v20/subpath",
        " v20",
        "v20 ",
        "v20\n",
        "v20; echo unsafe",
        "$(echo v20)",
        "`echo v20`",
        "${{ matrix.version }}",
        "${{ secrets.REF }}",
        "${{ matrix.version || 'v20' }}"
      ]
    ) {
      expect(readSetup(`cachix/install-nix-action@${ref}`, {})).toEqual(rejected)
    }
    expect(readSetup("cachix/install-nix-action", {})).toEqual(rejected)
  })

  it("preserves a literal nixpkgs channel or archive without assigning a tool version", () => {
    for (
      const path of [
        "nixpkgs=channel:nixos-unstable",
        "nixpkgs=channel:nixos-24.11",
        "nixpkgs=https://github.com/NixOS/nixpkgs/archive/nixpkgs-unstable.tar.gz"
      ]
    ) {
      expect(readSetup(uses, { NIX_PATH: path })).toEqual({ tools: [{ name: "nix", with: { nix_path: path } }] })
    }
  })

  it("rejects unsupported, duplicate, computed or multiline inputs", () => {
    for (
      const inputs of [
        { extra_nix_config: "experimental-features = nix-command flakes" },
        { extra_nix_config: "" },
        { github_access_token: "${{ secrets.GITHUB_TOKEN }}" },
        { token: "${{ secrets.TOKEN }}" },
        { install_url: "https://example.invalid/install" },
        { install_options: "--no-daemon" },
        { nix_path: "" },
        { nix_path: "nixpkgs=channel:nixos-unstable\nOTHER=value" },
        { nix_path: "nixpkgs=channel:nixos-unstable", NIX_PATH: "nixpkgs=channel:nixos-unstable" },
        { nix_path: "nixpkgs=channel:nixos-unstable", extra_nix_config: "" },
        { nix_path: "${{ matrix.path }}" },
        { nix_path: "nixpkgs=https://user:password@example.invalid/a.tar.gz" },
        { nix_path: "nixpkgs=https://github.com/NixOS/nixpkgs/archive/main.tar.gz?token=abc" },
        { nix_path: "nixpkgs=channel:nixos-unstable; echo other" },
        { version: "2.24.0" },
        { "nix-version": "${{ matrix.nix }}" },
        { unknown: false },
        { unknown: null },
        { unknown: undefined },
        { extra_nix_config: "", EXTRA_NIX_CONFIG: "" },
        { install_options: "$(echo unsafe); `echo unsafe`" },
        { version: "${{ matrix.nix || '2.24' }}" }
      ]
    ) {
      expect(readSetup(uses, inputs)).toEqual(rejected)
    }
  })

  it("rejects malformed input structures and hidden configuration", () => {
    for (
      const inputs of [
        null,
        false,
        true,
        0,
        "",
        "{}",
        "${{ matrix.inputs }}",
        [],
        [{}],
        { nested: {} },
        new Date(0),
        new Map(),
        Object.create({ install_options: "--daemon" }),
        Object.defineProperty({}, "token", { value: "hidden" }),
        { [Symbol("token")]: "hidden" }
      ]
    ) {
      expect(readSetup(uses, inputs)).toEqual(rejected)
    }
    expect(readSetup(uses, Object.create(null))).toEqual({ tools: [{ name: "nix" }] })
  })
})
