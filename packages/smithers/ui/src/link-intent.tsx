/** @jsxImportSource react */
import { type FocusEvent, type PointerEvent, type ReactNode, useLayoutEffect, useRef } from "react";
import { useInjectUiCss } from "./styles";

function linkAt(target: EventTarget | null) {
  return typeof Element !== "undefined" && target instanceof Element ? target.closest("a[href]") : null;
}

/**
 * The path a plain link opens in this tab: none for another origin, a new tab
 * or a download. Its search and hash are left out: what a preload warms is
 * the page, not a line on it.
 */
export function intentPath(target: EventTarget | null, origin: string): string | undefined {
  return linkPath(linkAt(target), origin);
}

function linkPath(anchor: Element | null, origin: string): string | undefined {
  if (anchor === null || !("href" in anchor) || typeof anchor.href !== "string") return undefined;
  const opens = anchor.getAttribute("target");
  if ((opens !== null && opens !== "" && opens !== "_self") || anchor.hasAttribute("download")) return undefined;
  if (!URL.canParse(anchor.href)) return undefined;
  const url = new URL(anchor.href);
  return url.origin === origin ? url.pathname : undefined;
}

export type LinkIntentProps = {
  /** How long the pointer or focus must rest on a link before `onIntent`, so a pointer sweeping a list asks nothing. */
  delayMs: number;
  /** A link's intent: the same-origin path it opens. Once per rest on a link. */
  onIntent: (path: string) => void;
  /** The origin a link must be on; the page's own by default. */
  origin?: string;
  children?: ReactNode;
};

type Source = "pointer" | "focus";
type Rest = { anchor: Element; timer?: ReturnType<typeof setTimeout> };

/**
 * Reports a plain link once after `delayMs` of continuous hover or focus.
 * Leaving with both ends the rest. Unmounting cancels pending callbacks.
 * The wrapper takes no box of its own (`display: contents`).
 */
export function LinkIntent({ delayMs, onIntent, origin, children }: LinkIntentProps) {
  useInjectUiCss();
  // Hover and focus share one rest on the same anchor, even after its timer fires.
  const active = useRef<Partial<Record<Source, Rest>>>({});
  useLayoutEffect(() => {
    const rests = active.current;
    return () => {
      clearTimeout(rests.pointer?.timer);
      clearTimeout(rests.focus?.timer);
      delete rests.pointer;
      delete rests.focus;
    };
  }, []);
  const update = (source: Source, anchor: Element | null) => {
    const rests = active.current;
    const previous = rests[source];
    if (previous?.anchor === anchor) return;
    const other = rests[source === "pointer" ? "focus" : "pointer"];
    if (previous && previous !== other) clearTimeout(previous.timer);
    delete rests[source];
    if (anchor === null) return;
    if (other?.anchor === anchor) {
      rests[source] = other;
      return;
    }
    const site = origin ?? window.location.origin;
    const path = linkPath(anchor, site);
    if (path === undefined) return;
    const rest: Rest = { anchor };
    rest.timer = setTimeout(() => {
      delete rest.timer;
      if (anchor.isConnected && linkPath(anchor, site) === path) onIntent(path);
    }, delayMs);
    rests[source] = rest;
  };
  const leave = (source: Source, event: PointerEvent | FocusEvent) => {
    const anchor = active.current[source]?.anchor;
    if (!anchor || anchor !== linkAt(event.target) || anchor === linkAt(event.relatedTarget)) return;
    update(source, null);
  };
  return (
    <div
      data-slot="link-intent"
      className="sui-link-intent"
      onPointerOver={(event) => update("pointer", linkAt(event.target))}
      onPointerOut={(event) => leave("pointer", event)}
      onPointerCancel={() => update("pointer", null)}
      onFocus={(event) => update("focus", linkAt(event.target))}
      onBlur={(event) => leave("focus", event)}
    >
      {children}
    </div>
  );
}
