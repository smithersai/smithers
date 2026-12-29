/** @jsxImportSource react */
import { processPatch, type CodeViewItem, type DiffsThemeNames, type FileDiffMetadata } from "@pierre/diffs";
import { CodeView, WorkerPoolContext } from "@pierre/diffs/react";
import { decodeGitPath, DEFAULT_THEME_KEY, type ResolvedPalette, themeRegistry, useResolvedPalette, useResolvedTheme } from "@smthrs/ui";
import { cn } from "@smthrs/ui-css";
import { useMemo, useState, type ReactNode } from "react";
import { useInjectRepoViewCss } from "./styles";
import { registerVibe } from "./vibe";
import { codeViewThemeKey, useCodeViewWorkerPool } from "./workerPool";

registerVibe();

/**
 * PierreDiffView is the high-fidelity, syntax-highlighted diff surface: it runs
 * a unified patch through `@pierre/diffs` `processPatch` and renders it with the
 * `CodeView` React widget, which tokenizes every line through Shiki. It lives in
 * `@smthrs/repo-view`, not `@smthrs/ui`, because `@pierre/diffs` is a heavy
 * widget dependency that only a consumer importing this package pays for.
 *
 * The component is fully props-driven with no app coupling. Multi's original
 * carried an app `Theme` import; here an optional `mode` prop overrides the
 * active house theme and maps onto a `DiffsThemeNames` value. Layout is a
 * `layout` prop (`"split"` side-by-side vs `"inline"` unified).
 */

export type PierreDiffMode = "light" | "dark";

/** Side-by-side (`split`) vs a single unified column (`inline`). */
export type PierreDiffLayout = "split" | "inline";

/**
 * Map the theme `mode` onto the Shiki-bundled `DiffsThemeNames` value CodeView
 * expects. Replaces Multi's coupling to the app `Theme` store.
 */
export function diffsThemeForMode(mode: PierreDiffMode, palette: ResolvedPalette = DEFAULT_THEME_KEY): DiffsThemeNames {
  const syntax = themeRegistry[palette].syntax;
  return mode === "dark" ? syntax.shikiDark : syntax.shikiLight;
}

/** Map the layout prop onto CodeView's `diffStyle` option. */
export function diffStyleForLayout(layout: PierreDiffLayout): "split" | "unified" {
  return layout === "inline" ? "unified" : "split";
}

function decodeQuotedPath(path: string): string | undefined {
  const quoted = /^"(.*)"$/.exec(path);
  return quoted ? decodeGitPath(quoted[1]!) : undefined;
}

/** Normalize a Git header spelling, including escaped paths whose quotes were removed. */
export function normalizeDiffPath(path: string | undefined): string {
  const raw = path ?? "";
  const decoded = decodeQuotedPath(raw) ?? (/\\(?:[0-7]{3}|[abtnvfr"\\])/.test(raw) ? decodeGitPath(raw) : raw);
  return decoded.replace(/^[ab]\//, "");
}

/** Pierre trims unquoted header names. Quote significant spaces before parsing, never hunk content. */
function quoteSpacedPaths(patch: string): string {
  // Leave ordinary patches untouched, even when they contain many hunks.
  if (!/^(?:(?:diff --git|rename|copy) .*[^\S\r\n]$|(?:rename|copy) (?:from|to) [^\S\r\n])/m.test(patch)) return patch;
  const headers = /^(diff --git |@@|--- |\+\+\+ |(?:rename|copy) (?:from|to) )([^\r\n\t]*)/gm;
  let inHeader = false;
  return patch.replace(headers, (line, field: string, value: string) => {
    if (field === "diff --git ") {
      inHeader = true;
      // With no hunks (mode or binary change) this can be the only name.
      // A rename or copy has its own single-path headers below.
      if (value === value.trimEnd()) return line;
      const path = value.slice(2, (value.length - 1) / 2);
      return value === `a/${path} b/${path}` ? `diff --git "a/${path}" "b/${path}"` : line;
    }
    if (field === "@@") inHeader = false;
    return inHeader && value !== value.trim() ? field + JSON.stringify(value) : line;
  });
}

/**
 * Parse a unified patch into the `CodeViewItem[]` CodeView renders, optionally
 * narrowed to a single file by its (normalized) path. `processPatch` runs in
 * throw-on-error mode so a malformed or partially synthesized patch would
 * otherwise throw straight out of render; with no error boundary in the consumer
 * tree that would blank the whole surface, so we degrade honestly to `[]` ("no
 * diff available") instead.
 */
export function patchToCodeViewItems(patch: string, selectedPath?: string | null): CodeViewItem<undefined>[] {
  if (!patch.trim()) return [];
  let files: FileDiffMetadata[];
  try {
    // Pierre derives cache keys from the prefix and file position alone. Neither identifies a revision.
    files = processPatch(quoteSpacedPaths(patch), { throwOnError: true }).files;
  } catch {
    return [];
  }

  // Pierre has decoded both names already. A second decode would turn a
  // literal backslash and n into a newline, or strip quotes from a real name.
  // CodeView needs unique IDs even for a delete followed by an add. Assign
  // them before filtering so switching selections keeps each section stable.
  const occurrences = new Map<string, number>();
  const items = files.map((file) => {
    const occurrence = (occurrences.get(file.name) ?? 0) + 1;
    occurrences.set(file.name, occurrence);
    // A Git repository path cannot contain an empty directory component.
    const id = occurrence === 1 ? file.name : `${file.name}//${occurrence}`;
    return { id, type: "diff" as const, fileDiff: file };
  });
  if (!selectedPath) return items;

  const matching = (path: string) => {
    const current = items.filter((item) => item.fileDiff.name === path);
    return current.length ? current : items.filter((item) => item.fileDiff.prevName === path);
  };
  let shown = matching(selectedPath);
  if (shown.length) return shown;
  const quoted = decodeQuotedPath(selectedPath);
  if (quoted !== undefined) shown = matching(quoted);
  const path = quoted ?? selectedPath;
  return !shown.length && /^[ab]\//.test(path) ? matching(path.slice(2)) : shown;
}

export type PierreDiffViewProps = {
  /** Trusted, static host CSS for the shadow surface; never supplied repository content. */
  unsafeCSS?: string;
  /** A unified diff (git-style) patch string. */
  patch: string;
  /** Side-by-side (`split`, default) or unified (`inline`) rendering. */
  layout?: PierreDiffLayout;
  /** Theme mode mapped onto a `DiffsThemeNames` value. Defaults to the active house theme. */
  mode?: PierreDiffMode;
  /** Palette override. Defaults to the active `data-palette` value. */
  palette?: ResolvedPalette;
  /**
   * When set, only the matching file in a multi-file patch is shown. A
   * selection that matches nothing shows the empty state, never the whole
   * patch. `a/`, `b/`, and quoted spellings work, with exact paths taking precedence.
   */
  selectedPath?: string | null;
  /** Extra class on the CodeView (and the empty-state fallback). */
  className?: string;
  /** Message shown when the patch is empty or unparseable. */
  emptyLabel?: ReactNode;
};

export function PierreDiffView({
  patch,
  unsafeCSS,
  layout = "split",
  mode,
  palette,
  selectedPath = null,
  className,
  emptyLabel,
}: PierreDiffViewProps) {
  useInjectRepoViewCss();
  const houseTheme = useResolvedTheme();
  const housePalette = useResolvedPalette();
  const resolvedMode = mode ?? houseTheme;
  const resolvedPalette = palette ?? housePalette;
  // Pierre keeps a controlled item with the same path until its version changes.
  const [revision, setRevision] = useState({ patch, version: 0 });
  const version = revision.patch === patch ? revision.version : revision.version + 1;
  if (revision.patch !== patch) setRevision({ patch, version });
  const items = useMemo(
    () => patchToCodeViewItems(patch, selectedPath).map((item) => ({ ...item, version })),
    [patch, selectedPath, version],
  );
  const theme = diffsThemeForMode(resolvedMode, resolvedPalette);
  // Tokenizing runs in the theme's worker pool, as for a code view; pierre takes the pool when CodeView mounts, so the key remounts it.
  const { manager, waiting } = useCodeViewWorkerPool(theme);

  if (items.length === 0) {
    return (
      <div
        className={cn("sui-pierre-diff-empty", className)}
        data-slot="pierre-diff-view"
        data-theme-mode={resolvedMode}
        data-palette={resolvedPalette}
      >
        {emptyLabel ?? "No diff"}
      </div>
    );
  }

  /*
   * No `renderHeaderMetadata`: pierre's own file header already prints the
   * per-file `-N +N` counts (`createFileHeaderElement`), so a second stat in
   * the metadata slot showed every count twice.
   */
  return (
    <div
      className="sui-pierre-diff-frame"
      data-slot="pierre-diff-view"
      data-theme-mode={resolvedMode}
      data-palette={resolvedPalette}
    >
      {waiting ? null : (
        <WorkerPoolContext.Provider value={manager}>
          <CodeView
            key={manager === undefined ? "main-thread" : `worker:${codeViewThemeKey(theme)}`}
            className={cn("sui-pierre-diff", className)}
            disableWorkerPool={manager === undefined}
            items={items}
            options={{
              unsafeCSS,
              collapsedContextThreshold: 12,
              diffIndicators: "bars",
              diffStyle: diffStyleForLayout(layout),
              hunkSeparators: "metadata",
              overflow: "wrap",
              stickyHeaders: true,
              theme,
              themeType: resolvedMode,
            }}
          />
        </WorkerPoolContext.Provider>
      )}
    </div>
  );
}
