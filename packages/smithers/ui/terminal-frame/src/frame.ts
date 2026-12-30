/**
 * The terminal frame runtime: the only script a `TerminalFrame`'s frame runs.
 *
 * It is trusted code, written by the page and pinned by its hash in the
 * frame's CSP, with xterm.js and its fit addon bundled in. It:
 *
 * 1. asks the page to connect with `terminal/initialize`, carrying the nonce
 *    the page wrote on the frame's `<html>` element, and takes the
 *    `MessagePort` the answer transfers;
 * 2. opens xterm with the answer's colors and access, and writes each
 *    `terminal/output` it is sent;
 * 3. posts `terminal/input` for what the person types, and never while
 *    read-only: then xterm's `disableStdin` is set and nothing listens;
 * 4. posts `terminal/resize` with the first size and after each fit that
 *    changes it;
 * 5. sends ⌘K and Ctrl+K back as `terminal/key` instead of to the shell; Esc
 *    dismisses a pending link confirmation and otherwise reaches the shell.
 *    Read-only Tab moves focus, and Ctrl+Shift+M toggles Tab focus navigation
 *    while writable;
 * 6. posts `terminal/link` for a web link a person clicked, an OSC 8 link or
 *    a URL in the text, and never follows a link itself. The destination is
 *    shown on hover; a URL label naming another host needs confirmation there.
 *
 * It loads no clipboard (OSC 52) addon.
 */
import type { IBufferLine, IBufferRange, IDisposable, ILink, ITheme, Terminal as XTerminal } from "@xterm/xterm";
import { initializeId, isPageKey, isRecord, isWebUrl, linksIn, maxInputLength, nonceAttribute } from "./protocol";

/** The xterm.js modules the frame runs. */
export type TerminalFrameModules = {
  readonly Terminal: typeof import("@xterm/xterm").Terminal;
  readonly FitAddon: typeof import("@xterm/addon-fit").FitAddon;
};

/** A frame's window, with its own constructors. */
export type FrameWindow = Window & typeof globalThis;

const fontFamily = "'JetBrains Mono', 'Fira Code', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

/** Starts the runtime in a frame's window. */
export const startTerminalFrame = (frame: FrameWindow, modules: TerminalFrameModules): void => {
  const document = frame.document;
  const html = document.documentElement;
  const parent = frame.parent;
  const nonce = html.getAttribute(nonceAttribute) ?? "";
  const screen = document.createElement("div");
  screen.setAttribute("data-smithers-terminal", "");
  document.body.appendChild(screen);
  let connected = false;

  const open = (port: MessagePort, options: Record<string, unknown>) => {
    const post = (method: string, params: Record<string, unknown>) =>
      port.postMessage({ jsonrpc: "2.0", method, params });
    const follow = (event: MouseEvent, url: string) => {
      if (event.isTrusted && isWebUrl(url)) post("terminal/link", { url });
    };
    const destination = document.createElement("button");
    destination.type = "button";
    destination.setAttribute("data-smithers-terminal-link", "");
    destination.hidden = true;
    document.body.appendChild(destination);
    let pendingLink: string | undefined;
    const preview = (_event: MouseEvent, url: string) => {
      // xterm hovers the link under a resting pointer again after each render;
      // that must not withdraw the confirmation the person was just offered.
      if (url === pendingLink) return;
      pendingLink = undefined;
      destination.hidden = !isWebUrl(url);
      destination.textContent = url;
      destination.disabled = true;
    };
    const leave = () => {
      if (pendingLink === undefined) destination.hidden = true;
    };
    const dismiss = () => {
      pendingLink = undefined;
      destination.hidden = true;
      destination.disabled = true;
    };
    destination.addEventListener("click", (event) => {
      // The second click of a double-click on a link under the strip lands here
      // before the person has read the destination: it confirms nothing.
      if (!event.isTrusted || event.detail > 1 || pendingLink === undefined) return;
      follow(event, pendingLink);
      dismiss();
      term.focus();
    });
    // Consume Escape before xterm sees it, whichever element has focus.
    document.addEventListener("keydown", (event) => {
      if (pendingLink === undefined || event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
      term.focus();
    }, true);
    screen.addEventListener("mousedown", () => {
      if (pendingLink === undefined) return;
      dismiss();
      term.focus();
    }, true);
    screen.addEventListener("focusin", () => {
      if (pendingLink !== undefined) dismiss();
    });
    const wrappedLine = (y: number) => {
      const buffer = term.buffer.active;
      let first = y - 1;
      while (first > 0 && buffer.getLine(first)?.isWrapped) first -= 1;
      const lines: Array<IBufferLine> = [];
      for (let line = buffer.getLine(first); line !== undefined && (lines.length === 0 || line.isWrapped); line = buffer.getLine(first + lines.length)) {
        lines.push(line);
      }
      const rows = lines.map((line, index) => {
        const next = lines[index + 1];
        // A double-width glyph can wrap one cell early. Exclude only xterm's
        // empty padding cell, preserving typed spaces and wide trailing cells.
        const last = line.getCell(line.length - 1);
        const padding = next?.getCell(0)?.getWidth() === 2 && last?.getWidth() === 1 && last.getChars() === "";
        return line.translateToString(next === undefined, 0, padding ? line.length - 1 : line.length);
      });
      return { first, lines, rows, text: rows.join("") };
    };

    const activate = (event: MouseEvent, url: string, range: IBufferRange) => {
      if (!event.isTrusted || !isWebUrl(url)) return;
      // xterm gives OSC 8 only the clicked physical row. Search the entire
      // wrapped line for a URL overlapping that range, including continuations.
      const { first, rows, text } = wrappedLine(range.start.y);
      const offset = (y: number, x: number) =>
        rows.slice(0, y - first - 1).join("").length +
        (term.buffer.active.getLine(y - 1)?.translateToString(false, 0, x).length ?? 0);
      const start = offset(range.start.y, range.start.x - 1);
      const end = offset(range.end.y, range.end.x);
      const misleading = linksIn(text, Infinity).some(({ start: index, url: label }) =>
        index < end && index + label.length > start && new URL(label).host !== new URL(url).host);
      if (misleading) {
        preview(event, url);
        pendingLink = url;
        destination.disabled = false;
        destination.focus();
      } else follow(event, url);
    };
    const term: XTerminal = new modules.Terminal({
      fontFamily,
      fontSize: 13,
      scrollback: 1000,
      cursorBlink: !frame.matchMedia("(prefers-reduced-motion: reduce)").matches,
      disableStdin: true,
      linkHandler: { activate, hover: preview, leave, allowNonHttpProtocols: false },
    });
    const fit = new modules.FitAddon();
    term.loadAddon(fit);

    let input: IDisposable | undefined;
    let tabMovesFocus = false;
    const apply = (next: Record<string, unknown>) => {
      if (next.theme === "light" || next.theme === "dark") html.setAttribute("data-theme", next.theme);
      if (isRecord(next.colors)) {
        const colors = next.colors as ITheme;
        term.options.theme = colors;
        document.body.style.background = colors.background ?? "";
        document.body.style.color = colors.foreground ?? "";
      }
      if (typeof next.screenReaderMode === "boolean") term.options.screenReaderMode = next.screenReaderMode;
      if (typeof next.readOnly === "boolean") {
        term.options.disableStdin = next.readOnly;
        input?.dispose();
        input = next.readOnly ? undefined : term.onData((data) => {
          for (let start = 0; start < data.length;) {
            let end = Math.min(start + maxInputLength, data.length);
            // The page may encode each chunk separately; never split a surrogate pair.
            const last = data.charCodeAt(end - 1);
            const next = data.charCodeAt(end);
            if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end -= 1;
            post("terminal/input", { data: data.slice(start, end) });
            start = end;
          }
        });
      }
    };

    term.attachCustomKeyEventHandler((event) => {
      if (event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === "m") {
        if (event.type === "keydown") {
          event.preventDefault();
          if (!event.repeat) tabMovesFocus = !tabMovesFocus;
        }
        return false;
      }
      if (event.key === "Tab" && (term.options.disableStdin || tabMovesFocus)) return false;
      if (!isPageKey(event)) return true;
      if (event.type === "keydown") {
        event.preventDefault();
        const { key, metaKey, ctrlKey, shiftKey, altKey } = event;
        post("terminal/key", { key, metaKey, ctrlKey, shiftKey, altKey });
      }
      return false;
    });
    term.registerLinkProvider({
      provideLinks: (y, callback) => {
        // A line longer than the terminal is wide wraps onto rows marked `isWrapped`.
        // Links are found in the whole line row `y` is part of, so a URL that wraps is
        // offered whole, from any of its rows, and never as its first row alone.
        const { first, lines, rows, text } = wrappedLine(y);
        // xterm compares occupied columns on the requested row. A link from
        // another row can hide a real hit, so only map matches touching y.
        const target = y - first - 1;
        let from = 0;
        for (let i = 0; i < target; i++) from += rows[i]!.length;
        const to = from + (rows[target]?.length ?? 0);
        const matches = linksIn(text).filter(({ start, url }) => start < to && start + url.length > from);

        // String offsets count UTF-16 units; xterm ranges count cells. A wide
        // character has a trailing width-zero cell, and a combining sequence
        // or surrogate pair can put several string units in a single cell.
        // Matches arrive in order. Reuse one cursor across both endpoints
        // of every match and skip whole rows using their translated lengths.
        let row = 0;
        let rowStart = 0;
        let x = 0;
        let nextOffset = 0;
        let width = 0;
        const cell = (offset: number, end = false) => {
          while (row < rows.length - 1 && offset >= rowStart + rows[row]!.length) {
            rowStart += rows[row++]!.length;
            nextOffset = rowStart;
            x = 0;
          }
          const line = lines[row]!;
          while (nextOffset <= offset) {
            const value = line.getCell(x++)!;
            width = value.getWidth();
            if (width !== 0) nextOffset += (value.getChars() || " ").length;
          }
          return { x: end ? x + width - 1 : x, y: first + row + 1 };
        };
        const links = matches.map(({ start, url }): ILink => ({
          range: { start: cell(start), end: cell(start + url.length - 1, true) },
          text: url,
          activate: follow,
          hover: preview,
          leave,
        }));
        callback(links.length === 0 ? undefined : links);
      },
    });

    term.open(screen);
    apply(options);
    const fitScreen = () => {
      // A collapsed pane would force xterm to its minimum grid and reflow the shell.
      if (screen.clientWidth > 0 && screen.clientHeight > 0) fit.fit();
    };
    fitScreen();
    post("terminal/resize", { cols: term.cols, rows: term.rows });
    term.onResize(({ cols, rows }) => post("terminal/resize", { cols, rows }));
    if (typeof frame.ResizeObserver === "function") new frame.ResizeObserver(fitScreen).observe(screen);
    else frame.addEventListener("resize", fitScreen);

    port.onmessage = (event: MessageEvent) => {
      const message: unknown = event.data;
      if (!isRecord(message) || !isRecord(message.params)) return;
      if (message.method === "terminal/output" && message.params.bytes instanceof Uint8Array) {
        term.write(message.params.bytes);
      } else if (message.method === "terminal/options") apply(message.params);
      else if (message.method === "terminal/focus") term.focus();
    };
  };

  frame.addEventListener("message", (event: MessageEvent) => {
    if (connected || event.source !== parent) return;
    const data: unknown = event.data;
    if (!isRecord(data) || data.id !== initializeId || !isRecord(data.result) || event.ports.length !== 1) return;
    connected = true;
    open(event.ports[0]!, data.result);
  });

  parent.postMessage({ jsonrpc: "2.0", id: initializeId, method: "terminal/initialize", params: { nonce } }, "*");
};
