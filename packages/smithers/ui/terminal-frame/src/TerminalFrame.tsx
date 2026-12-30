/** @jsxImportSource react */
import { newNonce, themeRegistry, useNearScreen, useResolvedPalette } from "@smthrs/ui";
import { cn } from "@smthrs/ui-css";
import { ViewCsp } from "@smthrs/views";
import { type ComponentProps, type Ref, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { terminalFrameCss } from "./frameCss";
import {
  acceptsInitialize,
  decodeFrameMessage,
  initializeId,
  type TerminalFrameKey,
  type TerminalFrameTheme,
} from "./protocol";
import { terminalFrameRuntime } from "./runtime.generated";

/** Writes the shell's output into the frame. */
export type TerminalFrameWriter = {
  /**
   * Takes the bytes: a `Uint8Array` that spans its whole buffer is
   * transferred to the frame, so the caller must not use it again. A string
   * is sent as UTF-8.
   */
  readonly output: (bytes: Uint8Array | string) => void;
};

/** Called once the frame is connected, with its writer; returns the teardown. */
export type TerminalFrameStream = (write: TerminalFrameWriter) => () => void;

/** What a `ref` to a `TerminalFrame` can do. */
export type TerminalFrameHandle = {
  /** Focuses the terminal. */
  readonly focus: () => void;
};

export type TerminalFrameProps = Omit<ComponentProps<"div">, "children" | "title" | "onInput" | "onResize" | "ref"> & {
  /** The frame's accessible name. */
  title: string;
  theme: TerminalFrameTheme;
  /** Watch only: xterm's `disableStdin` is set, and no input reaches `onInput`. */
  readOnly?: boolean | undefined;
  /** Expose terminal output through xterm's accessible rows and live region. Defaults to false. */
  screenReaderMode?: boolean | undefined;
  /** Called each time the frame connects; the returned teardown runs when it goes. */
  stream: TerminalFrameStream;
  /** What the person typed, and the terminal's own replies. Never called while `readOnly`. */
  onInput: (data: string) => void;
  /** The terminal's size: first, then after each fit that changes it. */
  onResize: (cols: number, rows: number) => void;
  /** ⌘K or Ctrl+K pressed in the terminal; it never reaches the shell. */
  onKey?: ((key: TerminalFrameKey) => void) | undefined;
  /** A web link the person clicked. Defaults to opening it in a new context with no opener and no referrer. */
  onLink?: ((url: string) => void) | undefined;
  /** The frame runtime; defaults to the one this package builds. */
  runtime?: string | undefined;
  ref?: Ref<TerminalFrameHandle> | undefined;
};

const encoder = new TextEncoder();

const sendFocus = (port: MessagePort) => {
  port.postMessage({ jsonrpc: "2.0", method: "terminal/focus", params: {} });
};

const openLink = (url: string) => {
  globalThis.open(url, "_blank", "noopener,noreferrer");
};

/** Whether the page has a person's recent click or keypress, or `true` where the browser cannot tell. */
const activated = (): boolean => {
  const activation = (globalThis.navigator as { userActivation?: { readonly isActive: boolean } }).userActivation;
  return activation === undefined || activation.isActive;
};

/** The bytes to transfer: the array itself when it spans its buffer, else a copy that does. */
const transferable = (data: Uint8Array | string): Uint8Array<ArrayBuffer> => {
  if (typeof data === "string") return encoder.encode(data);
  const whole = data.buffer instanceof ArrayBuffer && data.byteOffset === 0 && data.byteLength === data.buffer.byteLength;
  return whole ? (data as Uint8Array<ArrayBuffer>) : data.slice();
};

/**
 * A terminal in a sandboxed frame: xterm.js runs in an opaque origin, and the
 * page holds the connection.
 *
 * The frame is `<iframe sandbox="allow-scripts" srcdoc>` whose CSP admits only
 * the frame runtime, pinned by hash, and no network. The page answers one
 * `terminal/initialize`, from this frame with this mount's nonce, and talks to
 * the frame over the port it transfers: output in, input, size, ⌘K and links
 * out. A link opens only from a person's click. The frame mounts only while it
 * is near the screen.
 */
export function TerminalFrame({
  title,
  theme,
  readOnly = false,
  screenReaderMode = false,
  stream,
  onInput,
  onResize,
  onKey,
  onLink,
  runtime = terminalFrameRuntime,
  ref,
  className,
  style,
  ...props
}: TerminalFrameProps) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const visible = useNearScreen(host);
  const frame = useRef<HTMLIFrameElement>(null);
  const colors = themeRegistry[useResolvedPalette()].terminal[theme];
  const options = useMemo(() => ({ theme, colors, readOnly, screenReaderMode }), [theme, colors, readOnly, screenReaderMode]);
  const connection = useRef<{ source: Window; nonce: string; port: MessagePort } | null>(null);
  const pendingFocus = useRef<Window | null>(null);

  // Moving a mounted iframe can replace its window. Give the new document
  // its own connection without answering an initialize twice for one nonce.
  const [reloads, setReloads] = useState(0);
  const nonce = useMemo(() => (visible ? newNonce() : ""), [visible, runtime, reloads]);
  // Seed each new document with this render's theme. Later changes travel over the port.
  const srcDoc = useMemo(
    () =>
      visible
        ? ViewCsp.frameDocument({ runtime, nonce, theme, styles: terminalFrameCss })
        : undefined,
    [visible, runtime, nonce],
  );

  // A suspended render must not change the mounted terminal's input policy or callbacks.
  const latest = useRef({ nonce, options, stream, onInput, onResize, onKey, onLink });
  useLayoutEffect(() => {
    if (latest.current.nonce !== nonce) pendingFocus.current = null;
    latest.current = { nonce, options, stream, onInput, onResize, onKey, onLink };
  });

  useEffect(() => {
    if (!visible) return;
    let teardown: (() => void) | undefined;
    const route = (raw: unknown) => {
      const message = decodeFrameMessage(raw);
      if (message === undefined || latest.current.nonce !== nonce) return;
      const current = latest.current;
      if (message.method === "terminal/input") {
        if (!current.options.readOnly) current.onInput(message.data);
      } else if (message.method === "terminal/resize") current.onResize(message.cols, message.rows);
      else if (message.method === "terminal/key") current.onKey?.(message.key);
      else if (activated()) (current.onLink ?? openLink)(message.url);
    };
    const onMessage = (event: MessageEvent) => {
      const target = frame.current;
      const source = event.source;
      if (!target || !source || source !== target.contentWindow || connection.current !== null) return;
      if (latest.current.nonce !== nonce || !acceptsInitialize(event.data, nonce)) return;
      const channel = new MessageChannel();
      const connected = channel.port1;
      connection.current = { source, nonce, port: connected };
      connected.onmessage = (message) => route(message.data);
      (source as Window).postMessage({ jsonrpc: "2.0", id: initializeId, result: latest.current.options }, "*", [
        channel.port2,
      ]);
      const requested = pendingFocus.current;
      pendingFocus.current = null;
      if (requested === source && target.ownerDocument.activeElement === target) sendFocus(connected);
      teardown = latest.current.stream({
        output: (data) => {
          if (connection.current?.port !== connected) return;
          const bytes = transferable(data);
          connected.postMessage({ jsonrpc: "2.0", method: "terminal/output", params: { bytes } }, [bytes.buffer]);
        },
      });
    };
    globalThis.addEventListener("message", onMessage);
    return () => {
      globalThis.removeEventListener("message", onMessage);
      connection.current?.port.close();
      connection.current = null;
      teardown?.();
    };
  }, [visible, nonce]);

  useEffect(() => {
    connection.current?.port.postMessage({ jsonrpc: "2.0", method: "terminal/options", params: options });
  }, [options]);

  useImperativeHandle(ref, () => ({
    focus: () => {
      const target = frame.current;
      if (!target) return;
      target.focus();
      const source = target.contentWindow;
      if (!source || target !== frame.current) return;
      const active = connection.current;
      if (active?.source === source && active.nonce === latest.current.nonce) sendFocus(active.port);
      else if (target.ownerDocument.activeElement === target) pendingFocus.current = source;
    },
  }), []);

  return (
    <div
      ref={setHost}
      data-slot="terminal-frame"
      className={cn("sui-terminal-frame", className)}
      style={{ background: colors.background, ...style }}
      {...props}
    >
      {srcDoc === undefined ? null : (
        <iframe
          ref={frame}
          title={title}
          sandbox={ViewCsp.sandbox}
          referrerPolicy="no-referrer"
          srcDoc={srcDoc}
          onBlur={() => { pendingFocus.current = null; }}
          onLoad={(event) => {
            if (connection.current !== null && connection.current.source !== event.currentTarget.contentWindow) {
              setReloads((count) => count + 1);
            }
          }}
          style={{ display: "block", width: "100%", height: "100%", border: 0 }}
        />
      )}
    </div>
  );
}
