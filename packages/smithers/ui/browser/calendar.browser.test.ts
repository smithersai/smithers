import { expect, test } from "bun:test";
import { build } from "esbuild";
import { chromium } from "playwright";

test("Calendar keeps all six controls usable in a narrow column", async () => {
  const host = await build({
    stdin: {
      resolveDir: import.meta.dir,
      loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import { Calendar } from "../src/calendar/Calendar";
        import { SmithersUiStyles } from "../src/styles";
        createRoot(document.getElementById("app")).render(<>
          <SmithersUiStyles withTheme />
          <Calendar now={Date.UTC(2026, 11, 18)} events={[]} defaultView="agenda" />
        </>);
      `,
    },
    bundle: true,
    write: false,
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 720 }, reducedMotion: "reduce" });
    await page.setContent('<!doctype html><div id="app"></div>');
    await page.addScriptTag({ content: host.outputFiles[0]!.text });
    const view = page.getByRole("group", { name: "Calendar view" });
    await view.waitFor();
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 720 });
      // The same layout must work in a sidebar on a wide display.
      if (width === 1280) await page.locator("#app").evaluate((el) => { el.style.width = "304px"; });
      const layout = await page.locator(".sui-cal-header").evaluate((header) => {
        const bounds = header.getBoundingClientRect();
        const buttons = Array.from(header.querySelectorAll("button"));
        return {
          count: buttons.length,
          overflow: header.scrollWidth - header.clientWidth,
          fits: buttons.every((button) => {
            const r = button.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && r.left >= bounds.left && r.right <= bounds.right + 0.5 &&
              button.scrollWidth <= button.clientWidth && button.scrollHeight <= button.clientHeight;
          }),
        };
      });
      expect(layout).toEqual({ count: 6, overflow: 0, fits: true });
    }
    await view.getByRole("button", { name: "Week" }).click();
    expect(await view.getByRole("button", { name: "Week" }).getAttribute("aria-pressed")).toBe("true");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    expect(await view.getByRole("button", { name: "Agenda" }).getAttribute("aria-pressed")).toBe("true");

    // An active view already has a decorative shadow. Check the ring while
    // moving keyboard focus without changing the selection.
    const state = (name: string) =>
      view.getByRole("button", { name }).evaluate((button) => ({
        pressed: button.getAttribute("aria-pressed"),
        focused: button.matches(":focus-visible"),
        shadow: getComputedStyle(button).boxShadow,
      }));
    const checks = [];
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.keyboard.press("Shift+Tab");
      const week = await state("Week");
      const idleAgenda = await state("Agenda");
      await page.keyboard.press("Tab");
      const agenda = await state("Agenda");
      const idleWeek = await state("Week");
      expect(week).toMatchObject({ focused: true, pressed: "false" });
      expect(agenda).toMatchObject({ focused: true, pressed: "true" });
      expect(week.shadow).toContain("0px 0px 0px 3px");
      expect(week.shadow).not.toBe(idleWeek.shadow);
      checks.push({ colorScheme, ring: agenda.shadow === week.shadow && agenda.shadow !== idleAgenda.shadow });
    }
    expect(checks).toEqual([
      { colorScheme: "light", ring: true },
      { colorScheme: "dark", ring: true },
    ]);
  } finally {
    await browser.close();
  }
}, 60_000);
