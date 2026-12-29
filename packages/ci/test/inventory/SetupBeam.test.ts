import { describe, expect, it } from "vitest"
import { needsItsRunner, readSetup } from "../../src/inventory/Setup.vibe"

const uses = "erlef/setup-beam@v1"
const pin = "0123456789abcdef0123456789abcdef01234567"
const invalid = { tools: [], problem: expect.any(String) }

describe("readSetup for Beam", () => {
  it("reads OTP alone, including major and maintenance versions", () => {
    for (const version of [27, 27.3, "27", "27.3", "27.3.4", "27.3.4.1"]) {
      expect(readSetup(uses, { "otp-version": version })).toEqual({
        tools: [{ name: "beam", version: String(version) }]
      })
    }
  })

  it("reads optional Elixir versions and keeps the OTP build suffix", () => {
    for (const version of [1, 1.18, "1.18.4", "1.18.4-otp-27"]) {
      expect(readSetup(uses, { "otp-version": "27.3", "elixir-version": version })).toEqual({
        tools: [{ name: "beam", version: "27.3" }, { name: "elixir", version: String(version) }]
      })
    }
  })

  it("accepts commit pins and case-insensitive names without changing versions", () => {
    for (const action of [uses, `erlef/setup-beam@${pin}`, `ERLEF/SETUP-BEAM@${pin.toUpperCase()}`]) {
      expect(readSetup(action, { "OTP-VERSION": "27", "Elixir-Version": "1.18.4-otp-27" })).toEqual({
        tools: [{ name: "beam", version: "27" }, { name: "elixir", version: "1.18.4-otp-27" }]
      })
    }
  })

  it("preserves single matrix selections for runtime versions", () => {
    for (const version of ["${{ matrix.otp }}", "${{matrix.otp-version}}", "${{\tmatrix.OTP_27\t}}"]) {
      expect(readSetup(uses, { "otp-version": version })).toEqual({ tools: [{ name: "beam", version }] })
    }
    const otp = "${{ matrix.otp }}"
    const elixir = "${{ matrix.elixir }}"
    expect(readSetup(uses, { "otp-version": otp, "elixir-version": elixir })).toEqual({
      tools: [{ name: "beam", version: otp }, { name: "elixir", version: elixir }]
    })
    expect(readSetup(uses, { "otp-version": "27", "elixir-version": elixir })).toEqual({
      tools: [{ name: "beam", version: "27" }, { name: "elixir", version: elixir }]
    })
  })

  it("reads the newest release of a series and a value nested in the matrix", () => {
    const otp = "${{ matrix.pair.otp }}"
    for (
      const [version, elixir] of [["27.x", "1.17.x"], ["27.3.x", "1.x"], [otp, "${{matrix.pair.elixir}}"]] as const
    ) {
      expect(readSetup(uses, { "otp-version": version, "elixir-version": elixir })).toEqual({
        tools: [{ name: "beam", version }, { name: "elixir", version: elixir }]
      })
    }
    expect(readSetup("shivammathur/setup-php@v2", { "php-version": "8.x" })).toEqual({
      tools: [{ name: "php", version: "8.x" }]
    })
    expect(readSetup("shivammathur/setup-php@v2", { "php-version": "${{ matrix.php.version }}" })?.problem)
      .toBeUndefined()
  })

  it("rejects related actions with missing or unreviewed refs", () => {
    for (
      const action of [
        "erlef/setup-beam",
        "erlef/setup-beam@",
        "erlef/setup-beam@main",
        "erlef/setup-beam@v2",
        "erlef/setup-beam@v1.0.0-dev",
        `erlef/setup-beam@${pin.slice(1)}`,
        `erlef/setup-beam@${pin}0`,
        `erlef/setup-beam@${"g".repeat(40)}`,
        "erlef/setup-beam@v1@main",
        "erlef/setup-beam@v1\n",
        "erlef/setup-beam@v1; echo unsafe"
      ]
    ) {
      expect(readSetup(action, { "otp-version": "27" })).toEqual(invalid)
    }
  })

  it("keeps strict matching, rebar3 and Gleam versions with OTP", () => {
    const strict = { "version-type": "strict" }
    const setup = readSetup(uses, { "otp-version": "28.3.1", "elixir-version": "1.20.1", ...strict })
    expect(setup).toEqual({
      tools: [{ name: "beam", version: "28.3.1", with: strict }, { name: "elixir", version: "1.20.1" }]
    })
    expect(needsItsRunner(setup!.tools[0]!)).toBe(false)
    const more = { "gleam-version": "1.16.0", "rebar3-version": "3.24" }
    const [beam] = readSetup(uses, { "otp-version": "28", ...more })!.tools
    expect(beam).toEqual({ name: "beam", version: "28", with: more })
    expect(needsItsRunner(beam!)).toBe(true)
    expect(readSetup(uses, { "otp-version": "28", "rebar3-version": "nightly" })).toEqual(invalid)
    expect(readSetup(uses, { "otp-version": "28", "version-type": "exact" })).toEqual(invalid)
  })

  it("requires a mapping with an OTP version and rejects every unread option", () => {
    for (const inputs of [undefined, null, false, "27", [], ["27"], {}, { "elixir-version": "1.18.4" }]) {
      expect(readSetup(uses, inputs)).toEqual(invalid)
    }
    for (
      const key of [
        "version",
        "version-type",
        "version-file",
        "install-rebar",
        "rebar3-version",
        "hexpm-mirrors",
        "token",
        "cache"
      ]
    ) {
      expect(readSetup(uses, { "otp-version": "27", [key]: false })).toEqual(invalid)
    }
  })

  it("rejects duplicate aliases and malformed mappings without evaluating accessors", () => {
    for (
      const inputs of [
        { "otp-version": "27", "OTP-VERSION": "27" },
        { "otp-version": "27", "elixir-version": "1.18.4", "ELIXIR-VERSION": "1.18.4" },
        Object.create({ "otp-version": "27" }),
        new Date(0),
        { "otp-version": "27", [Symbol("extra")]: true },
        Object.defineProperty({}, "otp-version", { value: "27", enumerable: false }),
        Object.defineProperty({}, "otp-version", {
          enumerable: true,
          get: () => {
            throw new Error("must not read")
          }
        })
      ]
    ) {
      expect(readSetup(uses, inputs)).toEqual(invalid)
    }
    expect(readSetup(uses, Object.assign(Object.create(null), { "otp-version": "27" }))).toEqual({
      tools: [{ name: "beam", version: "27" }]
    })
  })

  it("rejects malformed, dynamic and shell-bearing versions in either input without leaking their text", () => {
    for (
      const version of [
        undefined,
        null,
        true,
        [],
        {},
        NaN,
        Infinity,
        -1,
        "",
        " 27",
        "27 ",
        "27\n",
        "27\r\n",
        "27\n.3",
        "27.03",
        "27..3",
        "27.",
        "v27",
        "x",
        "27.x.1",
        "27.X",
        "027.x",
        ">=27",
        "latest",
        "27 28",
        "27,28",
        "27; echo unsafe",
        "$(echo 27)",
        "`echo 27`",
        "$OTP_VERSION",
        "${{ secrets.OTP }}",
        "${{ env.OTP }}",
        "${{ inputs.otp }}",
        "${{ steps.pin.outputs.otp }}",
        "${{ matrix.otp || '27' }}",
        "${{ format('{0}', matrix.otp) }}",
        "${{ matrix['otp'] }}",
        "${{ matrix.versions..otp }}",
        "${{ matrix.versions.0 }}",
        "${{ matrix.* }}",
        "${{ matrix.27 }}",
        "${{ matrix. }}",
        "${{ matrix.otp }}-otp-27",
        "27${{ matrix.otp }}",
        "${{ matrix.otp }}${{ matrix.elixir }}",
        "${{\nmatrix.otp }}",
        "${{ matrix.otp }}\n",
        "ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      ]
    ) {
      for (
        const inputs of [
          { "otp-version": version },
          { "otp-version": "27", "elixir-version": version }
        ]
      ) {
        expect(readSetup(uses, inputs)).toEqual(invalid)
      }
    }
  })

  it("restricts the OTP build suffix to Elixir and one numeric OTP major", () => {
    expect(readSetup(uses, { "otp-version": "27-otp-27" })).toEqual(invalid)
    for (
      const version of [
        "1.18.4-otp-",
        "1.18.4-otp-027",
        "1.18.4-otp-27.3",
        "1.18.4-otp-27; echo unsafe",
        "1.18.4-rc.1"
      ]
    ) {
      expect(readSetup(uses, { "otp-version": "27", "elixir-version": version })).toEqual(invalid)
    }
  })
})
