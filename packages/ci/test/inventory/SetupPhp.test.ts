import { describe, expect, it } from "vitest"
import { readSetup } from "../../src/inventory/Setup.vibe"

const uses = "shivammathur/setup-php@v2"
const inputs = { "php-version": "8.3" }
const blocked = { tools: [], problem: expect.any(String) }

describe("readSetup for Php", () => {
  it("reads PHP from v2 releases and full commit pins", () => {
    for (const ref of ["v2", "v2.35", "v2.35.0", "a1".repeat(20), "AB".repeat(20)]) {
      expect(readSetup(`shivammathur/setup-php@${ref}`, inputs)).toEqual({
        tools: [{ name: "php", version: "8.3" }]
      })
    }
    expect(readSetup("ShivamMathur/Setup-Php@v2", { "PHP-VERSION": "8.4.1" })).toEqual({
      tools: [{ name: "php", version: "8.4.1" }]
    })
  })

  it("reads numeric major.minor and major.minor.patch scalars", () => {
    for (const version of ["7.4", "8.0", "8.10", "8.3.12", 8.3]) {
      expect(readSetup(uses, { "php-version": version })).toEqual({
        tools: [{ name: "php", version: String(version) }]
      })
    }
  })

  it("preserves only simple matrix version expressions for later validation", () => {
    for (const version of ["${{ matrix.php }}", "${{matrix.php-version}}", "${{ matrix.PHP_8 }}"]) {
      expect(readSetup(uses, { "php-version": version })).toEqual({ tools: [{ name: "php", version }] })
    }
  })

  it("blocks related actions with unreviewed or malformed refs", () => {
    for (
      const ref of [
        "",
        "v1",
        "v3",
        "main",
        "latest",
        "v2-beta",
        "v2.1.0.1",
        "v2.1;echo unsafe",
        "a".repeat(39),
        "a".repeat(41),
        "g".repeat(40),
        "v2@main",
        "v2\n",
        "${{ matrix.ref }}"
      ]
    ) {
      expect(readSetup(`shivammathur/setup-php@${ref}`, inputs)).toEqual(blocked)
    }
    expect(readSetup("shivammathur/setup-php", inputs)).toEqual(blocked)
  })

  it("blocks missing versions and malformed input structures", () => {
    for (const given of [undefined, null, true, 8.3, "8.3", [], [inputs], {}, new Date(0)]) {
      expect(readSetup(uses, given)).toEqual(blocked)
    }
    for (const version of [undefined, null, true, false, {}, [], ["8.3"], NaN, Infinity]) {
      expect(readSetup(uses, { "php-version": version })).toEqual(blocked)
    }
  })

  it("reads only literal Composer and coverage opt-out requests", () => {
    expect(readSetup(uses, { ...inputs, TOOLS: "composer", Coverage: "none" })).toEqual({
      tools: [{ name: "php", version: "8.3", phpComposer: true, phpCoverageNone: true }]
    })
    for (const tools of ["composer, phpunit", "composer:v2", "composer ", "${{ matrix.tools }}"]) {
      expect(readSetup(uses, { ...inputs, tools, coverage: "none" })).toEqual(blocked)
    }
    expect(readSetup(uses, { ...inputs, tools: "composer", Tools: "composer" })).toEqual(blocked)
  })

  it("blocks unmodeled inputs, including disabled or empty options", () => {
    for (
      const key of [
        "tools",
        "ini-values",
        "ini-file",
        "extensions",
        "github-token",
        "token",
        "php-version-file",
        "cache",
        "unknown",
        "__proto__"
      ]
    ) {
      for (const value of [undefined, null, "", false, "none", "${{ secrets.TOKEN }}"]) {
        expect(readSetup(uses, { ...inputs, [key]: value })).toEqual(blocked)
      }
    }
    for (const coverage of [undefined, null, "", false, "pcov", "xdebug", "none ", "${{ secrets.TOKEN }}"]) {
      expect(readSetup(uses, { ...inputs, coverage, tools: "composer" })).toEqual(blocked)
    }
    expect(readSetup(uses, { ...inputs, "PHP-VERSION": "8.3" })).toEqual(blocked)
    expect(readSetup(uses, { ...inputs, "PHP-VERSION": "8.4" })).toEqual(blocked)
    expect(readSetup(uses, { "php_version": "8.3" })).toEqual(blocked)
  })

  it("rejects accessors, hidden inputs, symbols and inherited input structures", () => {
    const accessor = Object.defineProperty({}, "php-version", {
      enumerable: true,
      get: () => {
        throw new Error("input accessors must not run")
      }
    })
    const hidden = Object.defineProperty({ ...inputs }, "coverage", { value: "none" })
    const hiddenVersion = Object.defineProperty({}, "php-version", { value: "8.3" })
    const symbolic = { ...inputs, [Symbol("coverage")]: "none" }
    const inherited: unknown = Object.create(inputs)
    for (const given of [accessor, hidden, hiddenVersion, symbolic, inherited]) {
      expect(readSetup(uses, given)).toEqual(blocked)
    }
  })

  it("blocks version ranges, shell fragments and expressions beyond matrix.KEY", () => {
    for (
      const version of [
        "",
        "8",
        8,
        "08.3",
        "8.03",
        "8.3.01",
        "8.3.1.2",
        "8.x",
        "latest",
        "nightly",
        "v8.3",
        "8.3RC1",
        ">=8.3",
        "8.3,8.4",
        "8.3 8.4",
        " 8.3",
        "8.3 ",
        "8.3\n",
        "8.3\r\n",
        "8.3; echo unsafe",
        "$(echo 8.3)",
        "`echo 8.3`",
        "8.3 && echo unsafe",
        "$PHP_VERSION",
        "${{ secrets.PHP_VERSION }}",
        "${{ env.PHP_VERSION }}",
        "${{ inputs.php }}",
        "${{ matrix.php || '8.3' }}",
        "${{ matrix.php.version }}",
        "${{ matrix['php'] }}",
        "${{ matrix.8php }}",
        "${{matrix.}}",
        "${{ matrix.php }}.1",
        "8.${{ matrix.minor }}",
        "${{ matrix.php }}${{ matrix.other }}",
        "${{\nmatrix.php }}",
        "${{ matrix.php }}\n"
      ]
    ) {
      expect(readSetup(uses, { "php-version": version })).toEqual(blocked)
    }
  })
})
