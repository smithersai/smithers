/** Chromium supplies text layout, scroll events and ResizeObserver delivery. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { build } from "esbuild";
import { join } from "node:path";
import { type Browser, chromium } from "playwright";

let browser: Browser;
let host: string;

beforeAll(async () => {
  const result = await build({
    entryPoints: [join(import.meta.dir, "fixtures/collaborators.tsx")],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2022",
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
  });
  host = result.outputFiles[0]!.text;
  browser = await chromium.launch({ headless: true });
}, 60_000);

afterAll(async () => { await browser?.close(); });

async function open() {
  const page = await browser.newPage();
  await page.setContent('<!doctype html><style>* { box-sizing:border-box }</style><div id="app"></div>');
  await page.addScriptTag({ content: host });
  await page.waitForSelector('#code [data-name="Ben"]', { state: "attached" });
  return page;
}

test("a field resize reflows the mirror without a React render and stops updating it after unmount", async () => {
  const page = await open();
  try {
    const sizes = await page.locator("#wrapped").evaluate(async (section) => {
      const field = section.querySelector("textarea")!;
      const mirror = section.querySelector<HTMLElement>(".sui-collaborator-mirror")!;
      const caret = section.querySelector('[data-name="Ben"]')!;
      const top = caret.getBoundingClientRect().top;
      // ResizeObserver runs between the animation frame callbacks of successive frames.
      const settle = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      field.style.width = "160px";
      await settle();
      const width = mirror.getBoundingClientRect().width;
      const movedDown = caret.getBoundingClientRect().top > top;
      section.querySelector("button")!.click();
      await settle();
      const lastWidth = mirror.style.width;
      field.style.width = "300px";
      await settle();
      return { width, movedDown, detached: !mirror.isConnected, stopped: mirror.style.width === lastWidth };
    });
    expect(sizes).toEqual({ width: 160, movedDown: true, detached: true, stopped: true });
  } finally { await page.close(); }
});

test("a caret past the visible width of a code field stays on the first row as it scrolls into view", async () => {
  const page = await open();
  try {
    const positions = await page.locator("#code").evaluate(async (section) => {
      const field = section.querySelector("textarea")!;
      const first = section.querySelector('[data-name="Ada"]')!;
      const last = section.querySelector('[data-name="Ben"]')!;
      const row = first.getBoundingClientRect().top;
      const before = last.getBoundingClientRect();
      const scrolled = new Promise<void>((resolve) => field.addEventListener("scroll", () => resolve(), { once: true }));
      field.scrollLeft = field.scrollWidth;
      await scrolled;
      const after = last.getBoundingClientRect();
      return {
        row,
        before: { top: before.top, left: before.left },
        after: { top: after.top, left: after.left },
        right: field.getBoundingClientRect().right,
        scroll: field.scrollLeft,
      };
    });
    expect(positions.before.top).toBe(positions.row);
    expect(positions.after.top).toBe(positions.row);
    expect(positions.before.left).toBeGreaterThan(positions.right);
    expect(positions.after.left).toBeLessThan(positions.right);
    expect(positions.before.left - positions.after.left).toBeCloseTo(positions.scroll, 1);
  } finally { await page.close(); }
});
