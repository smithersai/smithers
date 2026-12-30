// <Terminal> adapter under happy-dom: real createRoot + act, the same
// convention as radix-interaction.test.tsx. The emulator mounts through a
// dynamic `import("@xterm/xterm")` inside an effect, so every assertion polls
// via waitFor until the async open + write queue has flushed.
//
// The DOM comes from tests/happy-dom-preload.ts (bunfig `[test] preload`).
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ITerminalAddon, Terminal as XTerminal } from "@xterm/xterm";
import { paper } from "./theme-test-utils";
import { Terminal, terminalThemeFor, type TerminalError, type TerminalWriter } from "../src/adapters/terminal";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STYLE_ATTR = "data-smithers-ui-terminal";
const originalMatchMedia = window.matchMedia;
const originalMutationObserver = globalThis.MutationObserver;
const originalResizeObserver = globalThis.ResizeObserver;

let container: HTMLElement | undefined;
let root: Root | undefined;

afterEach(async () => {
  if (root) {
    const r = root;
    await act(async () => r.unmount());
    root = undefined;
  }
  container?.remove();
  container = undefined;
  document.querySelectorAll(`style[${STYLE_ATTR}]`).forEach((el) => el.remove());
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("data-palette");
  window.matchMedia = originalMatchMedia;
  globalThis.MutationObserver = originalMutationObserver;
  globalThis.ResizeObserver = originalResizeObserver;
});

async function render(element: ReactElement): Promise<void> {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const r = root;
  await act(async () => r.render(element));
}

/** Poll `get()` for a truthy value, flushing React work between attempts. */
async function waitFor<T>(get: () => T | null | undefined | false, timeoutMs = 8000): Promise<T> {
  const start = Date.now();
  for (;;) {
    let value: T | null | undefined | false = null as T | null;
    await act(async () => {
      value = get();
      await Promise.resolve();
    });
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** First visible buffer row as plain text (trailing whitespace trimmed). */
function line(term: XTerminal, row: number): string {
  return term.buffer.active.getLine(row)?.translateToString(true).trimEnd() ?? "";
}

describe("<Terminal> lines prop", () => {
  test("writes a fixed lines array into the emulator", async () => {
    let term: XTerminal | null = null;
    await render(<Terminal lines={["first line", "second line"]} onReady={(t) => (term = t)} />);
    const ready = await waitFor(() => term);
    await waitFor(() => line(ready, 0) === "first line");
    expect(line(ready, 0)).toBe("first line");
    expect(line(ready, 1)).toBe("second line");
  });
});

describe("<Terminal> stream seam", () => {
  test("appends incremental output pushed through the write seam", async () => {
    let term: XTerminal | null = null;
    let push: TerminalWriter | null = null;
    await render(<Terminal onReady={(t) => (term = t)} stream={(write) => void (push = write)} />);
    const ready = await waitFor(() => term);
    const writer = await waitFor(() => push);

    await act(async () => writer("streamed row\r\n"));
    await waitFor(() => line(ready, 0) === "streamed row");
    expect(line(ready, 0)).toBe("streamed row");

    // A second push appends on the next row rather than clobbering the first.
    await act(async () => writer("next row\r\n"));
    await waitFor(() => line(ready, 1) === "next row");
    expect(line(ready, 0)).toBe("streamed row");
    expect(line(ready, 1)).toBe("next row");
  });

  test("runs the stream teardown on unmount", async () => {
    let torn = false;
    let ready = false;
    await render(<Terminal onReady={() => (ready = true)} stream={() => () => void (torn = true)} />);
    // mount() subscribes right after onReady fires; wait for it before teardown.
    await waitFor(() => ready);
    const r = root!;
    await act(async () => r.unmount());
    root = undefined;
    expect(torn).toBe(true);
  });
});

describe("<Terminal> headless rendering", () => {
  test("renders the themed surface without throwing", async () => {
    await render(<Terminal lines={["ok"]} data-testid="term" theme="light" />);
    const surface = container?.querySelector('[data-slot="terminal"]');
    expect(surface).toBeTruthy();
    expect(surface?.getAttribute("data-testid")).toBe("term");
    expect(container?.querySelector('[data-slot="terminal-screen"]')).toBeTruthy();
  });

  test("ships the xterm stylesheet through the ui style seam, not a bare css import", async () => {
    await render(<Terminal lines={["x"]} />);
    const style = document.querySelector(`style[${STYLE_ATTR}]`);
    expect(style?.textContent).toContain(".xterm");
    expect(style?.textContent).toContain(".sui-terminal");
  });

  test("the default palette follows root data-theme toggles", async () => {
    const notifyThemeChanges: (() => void)[] = [];
    globalThis.MutationObserver = class {
      constructor(callback: MutationCallback) {
        notifyThemeChanges.push(() => callback([], this as unknown as MutationObserver));
      }
      disconnect() {}
      observe() {}
      takeRecords(): MutationRecord[] {
        return [];
      }
    } as unknown as typeof MutationObserver;

    document.documentElement.setAttribute("data-theme", "light");
    let term: XTerminal | null = null;
    await render(<Terminal lines={["theme"]} onReady={(next) => (term = next)} />);
    const ready = await waitFor(() => term);
    await waitFor(() => notifyThemeChanges.length > 0);
    expect(container?.querySelector('[data-slot="terminal"]')?.getAttribute("data-theme-mode")).toBe("light");
    expect(ready.options.theme?.background).toBe(paper.terminal.light.background);

    await act(async () => {
      document.documentElement.setAttribute("data-theme", "dark");
      for (const notify of notifyThemeChanges) notify();
      await Promise.resolve();
    });
    await waitFor(() => ready.options.theme?.background === paper.terminal.dark.background);
    expect(container?.querySelector('[data-slot="terminal"]')?.getAttribute("data-theme-mode")).toBe("dark");
    expect(ready.options.theme?.background).toBe(paper.terminal.dark.background);
  });

  test("uses registry terminal palettes", () => {
    for (const mode of ["light", "dark"] as const) {
      const palette = terminalThemeFor("paper", mode);
      expect(palette.background).toBe(paper.terminal[mode].background);
      expect(palette.foreground).toBe(paper.terminal[mode].foreground);
      expect(palette.red).toBeTruthy();
      expect(palette.brightRed).toBeTruthy();
    }
  });

  test("disables xterm cursor blinking when reduced motion is preferred", async () => {
    window.matchMedia = ((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return true;
      },
    })) as typeof window.matchMedia;
    let term: XTerminal | null = null;
    await render(<Terminal cursorBlink onReady={(next) => (term = next)} />);
    const ready = await waitFor(() => term);
    expect(ready.options.cursorBlink).toBe(false);
  });

  test("follows reduced-motion preference changes while mounted", async () => {
    const listeners = new Set<EventListenerOrEventListenerObject>();
    const mediaQueries: MediaQueryList[] = [];
    window.matchMedia = (query: string): MediaQueryList => {
      const events = new EventTarget();
      const add = events.addEventListener.bind(events), remove = events.removeEventListener.bind(events);
      const media = Object.assign(events, {
        matches: false,
        media: query,
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) {
          if (listener) listeners.add(listener);
          add(type, listener, options);
        },
        removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) {
          if (listener) listeners.delete(listener);
          remove(type, listener, options);
        },
      });
      mediaQueries.push(media);
      return media;
    };
    let term: XTerminal | null = null;
    await render(<Terminal cursorBlink onReady={(next) => (term = next)} />);
    const ready = await waitFor(() => term);
    expect(ready.options.cursorBlink).toBe(true);
    expect(listeners.size).toBeGreaterThan(0);

    await act(async () => {
      for (const media of mediaQueries) media.dispatchEvent(new MediaQueryListEvent("change", { matches: true }));
      await Promise.resolve();
    });
    expect(ready.options.cursorBlink).toBe(false);

    await act(async () => {
      for (const media of mediaQueries) media.dispatchEvent(new MediaQueryListEvent("change", { matches: false }));
      await Promise.resolve();
    });
    expect(ready.options.cursorBlink).toBe(true);

    const mounted = root!;
    await act(async () => mounted.unmount());
    root = undefined;
    expect(listeners.size).toBe(0);
  });
});

describe("<Terminal> sizing", () => {
  // happy-dom has no layout. Supply measurements to xterm's real buffer.
  async function sizingModules(fit: (display: XTerminal) => void, screen = { width: 900, height: 400 }) {
    const { Terminal: Xterm } = await import("@xterm/xterm");
    const { FitAddon } = await import("@xterm/addon-fit");
    let display: XTerminal;
    class HeadlessTerminal extends Xterm {
      override open(host: HTMLElement) {
        display = this;
        Object.defineProperties(host, {
          clientWidth: { get: () => screen.width },
          clientHeight: { get: () => screen.height },
        });
      }
    }
    class TestFit extends FitAddon {
      override fit() {
        fit(display);
      }
    }
    return { Terminal: HeadlessTerminal, FitAddon: TestFit };
  }

  test("reports the fitted dimensions before ready without a ResizeObserver", async () => {
    Reflect.set(globalThis, "ResizeObserver", undefined);
    expect(typeof ResizeObserver).toBe("undefined");
    const events: Array<{ cols: number; rows: number } | "ready"> = [];
    await render(
      <Terminal
        loadModules={() => sizingModules((display) => display.resize(113, 37))}
        onResize={(size) => events.push(size)}
        onReady={() => events.push("ready")}
      />,
    );
    await waitFor(() => events.includes("ready"));
    expect(events).toEqual([{ cols: 113, rows: 37 }, "ready"]);
  });

  test("without ResizeObserver the window refits a revealed screen and detaches on unmount", async () => {
    Reflect.set(globalThis, "ResizeObserver", undefined);
    const view = document.defaultView!;
    const add = spyOn(view, "addEventListener");
    const remove = spyOn(view, "removeEventListener");
    try {
      const screen = { width: 0, height: 400 };
      const sizes: Array<{ cols: number; rows: number }> = [];
      let ready = false;
      let fits = 0;
      const loadModules = () =>
        sizingModules((display) => {
          fits++;
          display.resize(screen.width / 10, 25);
        }, screen);
      await render(
        <Terminal loadModules={loadModules} onResize={(size) => sizes.push(size)} onReady={() => (ready = true)} />,
      );
      await waitFor(() => ready);
      const listener = add.mock.calls.find(([type]) => type === "resize")?.[1];
      expect(listener).toBeDefined();
      expect(fits).toBe(0);
      expect(sizes).toEqual([]);

      screen.width = 900;
      view.dispatchEvent(new Event("resize"));
      screen.width = 700;
      view.dispatchEvent(new Event("resize"));
      expect(sizes).toEqual([{ cols: 90, rows: 25 }, { cols: 70, rows: 25 }]);

      const mounted = root!;
      await act(async () => mounted.unmount());
      root = undefined;
      expect(remove).toHaveBeenCalledWith("resize", listener);
      view.dispatchEvent(new Event("resize"));
      expect(fits).toBe(2);
      expect(sizes).toHaveLength(2);
    } finally {
      add.mockRestore();
      remove.mockRestore();
    }
  });

  function mockResizeObserver() {
    let resize: (() => void) | undefined;
    globalThis.ResizeObserver = class {
      private readonly report: ResizeObserverCallback;
      constructor(report: ResizeObserverCallback) {
        this.report = report;
      }
      observe() {
        resize = () => this.report([], this);
      }
      unobserve() {}
      disconnect() {
        resize = undefined;
      }
    };
    return () => resize;
  }

  test("a failed fit skips stale dimensions until the next observed resize", async () => {
    const getResize = mockResizeObserver();
    const sizes: Array<{ cols: number; rows: number }> = [];
    let measurable = false;
    const loadModules = () =>
      sizingModules((display) => {
        if (!measurable) throw new Error("no layout");
        display.resize(92, 28);
      });
    await render(<Terminal loadModules={loadModules} onResize={(size) => sizes.push(size)} />);
    const notify = await waitFor(getResize);
    notify();
    expect(sizes).toEqual([]);
    measurable = true;
    notify();
    expect(sizes).toEqual([{ cols: 92, rows: 28 }]);
    measurable = false;
    notify();
    expect(sizes).toEqual([{ cols: 92, rows: 28 }]);
  });

  test("skips collapsed screens and reports each measurable fit, even at the same grid size", async () => {
    const getResize = mockResizeObserver();
    const screen = { width: 0, height: 400 };
    const sizes: Array<{ cols: number; rows: number }> = [];
    let fits = 0;
    const loadModules = () =>
      sizingModules((display) => {
        fits++;
        display.resize(80, 24);
      }, screen);
    await render(<Terminal loadModules={loadModules} onResize={(size) => sizes.push(size)} />);
    const notify = await waitFor(getResize);
    expect(fits).toBe(0);
    expect(sizes).toEqual([]);

    screen.width = 800;
    notify();
    expect(sizes).toEqual([{ cols: 80, rows: 24 }]);

    screen.height = 0;
    notify();
    expect(fits).toBe(1);
    expect(sizes).toEqual([{ cols: 80, rows: 24 }]);

    screen.height = 400;
    notify();
    document.defaultView!.dispatchEvent(new Event("resize"));
    expect(fits).toBe(2);
    expect(sizes).toEqual([{ cols: 80, rows: 24 }, { cols: 80, rows: 24 }]);

    const mounted = root!;
    await act(async () => mounted.unmount());
    root = undefined;
    expect(getResize()).toBeUndefined();
    notify(); // A queued observer callback can outlive the terminal.
    expect(fits).toBe(2);
    expect(sizes).toHaveLength(2);
  });
});

describe("<Terminal> startup failure", () => {
  for (const stage of ["loadAddon", "open"]) {
    test(`a failure in ${stage} shows an alert and disposes the unopened emulator once`, async () => {
      const { Terminal: Xterm } = await import("@xterm/xterm");
      const { FitAddon } = await import("@xterm/addon-fit");
      const cause = new Error(`${stage} failed`);
      const errors: TerminalError[] = [];
      const events: string[] = [];
      class FailingTerminal extends Xterm {
        override loadAddon(addon: ITerminalAddon) {
          if (stage === "loadAddon") throw cause;
          super.loadAddon(addon);
        }
        override open(host: HTMLElement) {
          host.textContent = "partial screen";
          throw cause;
        }
        override writeln() {
          events.push("writeln");
        }
        override dispose() {
          events.push("dispose");
          super.dispose();
        }
      }
      await render(
        <Terminal
          loadModules={async () => ({ Terminal: FailingTerminal, FitAddon })}
          onReady={() => events.push("ready")}
          onError={(error) => {
            if ("code" in error) errors.push(error);
          }}
        />,
      );
      await waitFor(() => errors.length > 0);
      expect(errors).toEqual([{ code: "terminal-start-failed", cause }]);
      expect(container!.querySelector('[data-slot="terminal"]')?.getAttribute("data-state")).toBe("failed");
      expect(container!.querySelector('[role="alert"]')?.textContent).toBe("Terminal failed to start.");
      expect(container!.querySelector('[data-slot="terminal-screen"]')?.childNodes.length).toBe(0);
      expect(events).toEqual(["dispose"]);
      const mounted = root!;
      await act(async () => mounted.unmount());
      root = undefined;
      expect(events).toEqual(["dispose"]);
    });
  }

  test("a module load failure reports terminal-start-failed and renders a visible alert", async () => {
    const cause = new Error("chunk load failed");
    const errors: TerminalError[] = [];
    await render(<Terminal loadModules={() => Promise.reject(cause)} onError={(error) => { expect("code" in error).toBe(true); if ("code" in error) errors.push(error); }} />);
    const alert = await waitFor(() => container!.querySelector<HTMLElement>('[data-slot="terminal-error"]'));
    expect(alert.getAttribute("role")).toBe("alert");
    expect(container!.querySelector('[data-slot="terminal"]')!.getAttribute("data-state")).toBe("failed");
    expect(errors).toEqual([{ code: "terminal-start-failed", cause }]);
  });

  test("a failure after the emulator opens still reports through onError", async () => {
    const cause = new Error("stream refused");
    const errors: TerminalError[] = [];
    await render(
      <Terminal
        stream={() => {
          throw cause;
        }}
        onError={(error) => { expect("code" in error).toBe(true); if ("code" in error) errors.push(error); }}
      />,
    );
    await waitFor(() => errors.length > 0);
    expect(errors).toEqual([{ code: "terminal-start-failed", cause }]);
    expect(container!.querySelector('[data-slot="terminal-error"]')).toBeNull();
  });
});
