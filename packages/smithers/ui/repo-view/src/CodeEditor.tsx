/** @jsxImportSource react */
import { defaultKeymap, history, historyKeymap, invertedEffects } from "@codemirror/commands";
import { Annotation, ChangeSet, Compartment, EditorState, MapMode, StateEffect, StateField, type Text, Transaction } from "@codemirror/state";
import { Decoration, type DecorationSet, drawSelection, EditorView, keymap, lineNumbers, WidgetType } from "@codemirror/view";
import { type Collaborator, type FieldSelection, personLane } from "@smthrs/ui";
import { useLayoutEffect, useRef } from "react";

/**
 * A file's text, edited in CodeMirror, by several people at once when they
 * share it. Controlled: `value` is the text as everyone typed it, and each
 * edit the person makes comes out through `onChange` with the text it was
 * made on (`base`), so the host can merge it with edits that arrived
 * meanwhile. A `value` that changes from outside, someone else's typing,
 * goes in as one transaction that CodeMirror maps the person's selection and
 * scroll through, and never comes back out as an edit. Everyone else's
 * carets and selections show in their colors, flagged with their names, as
 * `ChatComposer`'s do, with `@smthrs/ui`'s styles on the page.
 */
export type CodeEditorProps = {
  /** The open file's identity. Change it when switching documents to reset selection and Undo history. */
  readonly fileId?: string;
  readonly value: string;
  /** The person changed the text: the new text, the text it was made on, and their selection after. */
  readonly onChange?: (value: string, edit: { readonly base: string; readonly selection: FieldSelection }) => void;
  /** The person moved their caret or selection. */
  readonly onSelectionChange?: (selection: FieldSelection) => void;
  /** Everyone else's carets. */
  readonly collaborators?: ReadonlyArray<Collaborator>;
  /** Shows the text without letting the person change it. */
  readonly readOnly?: boolean;
  /** The editor's accessible name, such as the file's path. */
  readonly "aria-label"?: string;
  readonly className?: string;
};

/** Marks a change that came in from `value`, so it never goes out as the person's edit. */
const outside = Annotation.define<boolean>();

const setCollaborators = StateEffect.define<ReadonlyArray<Collaborator>>();

/** A collaborator's caret: a line in their color, flagged with their name. */
class CaretWidget extends WidgetType {
  constructor(readonly person: Collaborator) {
    super();
  }
  override eq(other: CaretWidget) {
    return other.person.id === this.person.id && other.person.name === this.person.name;
  }
  toDOM() {
    const caret = document.createElement("span");
    caret.className = "sui-collaborator-caret";
    caret.dataset.slot = "collaborator-caret";
    caret.dataset.name = this.person.name;
    caret.dataset.lane = String(personLane(this.person.id));
    caret.setAttribute("aria-hidden", "true");
    const name = document.createElement("span");
    name.className = "sui-collaborator-name";
    name.textContent = this.person.name;
    caret.append(name);
    return caret;
  }
}

/** Everyone else's carets and selections as decorations, at their places in `state`'s text. */
const decorationsOf = (state: EditorState, collaborators: ReadonlyArray<Collaborator>): DecorationSet => {
  const clamp = (index: number) => Math.max(0, Math.min(state.doc.length, index));
  const ranges = collaborators.flatMap((person) => {
    const from = clamp(Math.min(person.anchor, person.head));
    const to = clamp(Math.max(person.anchor, person.head));
    const lane = String(personLane(person.id));
    const selection = from < to
      ? [Decoration.mark({ class: "sui-collaborator-selection", attributes: { "data-lane": lane } }).range(from, to)]
      : [];
    return [...selection, Decoration.widget({ widget: new CaretWidget(person), side: 1 }).range(clamp(person.head))];
  });
  return Decoration.set(ranges, true);
};

/** The carets: replaced when the host sends new ones, moved with the text between. */
const carets = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (value, transaction) => {
    for (const effect of transaction.effects) {
      if (effect.is(setCollaborators)) return decorationsOf(transaction.state, effect.value);
    }
    return value.map(transaction.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "13px", backgroundColor: "transparent" },
  ".cm-scroller": { fontFamily: "var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)", lineHeight: "20px" },
  ".cm-gutters": { backgroundColor: "transparent", borderRight: "1px solid var(--border, #e5e0d6)", color: "var(--text-faint, #8a8579)" },
});

// History stores normalized text. Remember only the spellings of removed breaks.
// When CodeMirror groups edits it maps the new inverse through the previous
// ChangeSet. Peer ChangeDescs move the insertions but preserve their order.
const restoreBreak = StateEffect.define<{ at: number; text: string; before?: number }>({
  map(value, mapping) {
    if (!(mapping instanceof ChangeSet)) return value;
    // Drop breaks canceled by the group. Count the earlier inverse's inserted
    // breaks preceding this one, even if a peer has moved the whole group.
    if (mapping.mapPos(value.at, 1, MapMode.TrackAfter) === null) return undefined;
    let before = 0;
    mapping.iterChanges((_from, to, _fromB, _toB, inserted) => {
      if (to <= value.at) before += inserted.lines - 1;
    });
    return { ...value, before };
  },
});

// Joining a lone CR and LF expands the CR to CRLF. Track that boundary too.
const restoreCR = StateEffect.define<number>({
  map: (at, mapping) => {
    if (mapping instanceof ChangeSet) return at;
    return at <= mapping.length ? mapping.mapPos(at, -1, MapMode.TrackBefore) ?? undefined : undefined;
  },
});

function rememberBreaks(changes: ChangeSet, text: string, inFile: (position: number) => number) {
  const effects: StateEffect<unknown>[] = [];
  changes.iterChangedRanges((from, to, fromB) => {
    const start = inFile(from);
    // Both deletion and insertion can put a new LF next to a lone CR.
    // Remember which side originally owned a single character.
    if (text[start - 1] === "\r") effects.push(restoreCR.of(fromB));
    if (from === to) return;
    const end = inFile(to);
    let extra = 0;
    for (const match of text.slice(start, end).matchAll(/\r\n?|\n/g)) {
      effects.push(restoreBreak.of({ at: from + match.index! - extra, text: match[0] }));
      extra += match[0].length - 1;
    }
  });
  return effects;
}

function restoredBreaks(effects: readonly StateEffect<unknown>[]) {
  const breaks: string[] = [];
  const loneCRs = new Set<number>();
  // History delivers the newest edit first. Rebuild the stack oldest first
  // so popping one spelling per inserted break follows document order.
  for (let i = effects.length - 1; i >= 0; i--) {
    const effect = effects[i]!;
    if (effect.is(restoreBreak)) {
      const { text, before = 0 } = effect.value;
      breaks.splice(breaks.length - before, 0, text);
    }
    if (effect.is(restoreCR)) loneCRs.add(effect.value);
  }
  return {
    loneCRs,
    insert: (text: Text, separator: string) => breaks.length
      ? text.toString().replace(/\n/g, () => breaks.pop() ?? separator)
      : text.sliceString(0, text.length, separator),
  };
}

// CodeMirror counts each line break once. Index only the extra characters in CRLF
// so moving a caret doesn't scan the whole file. A caret inside a pair snaps left.
function fileText(text: string) {
  const pairs: number[] = [];
  for (let at = text.indexOf("\r\n"); at !== -1; at = text.indexOf("\r\n", at + 2)) pairs.push(at);

  function pairsBefore(position: number, inEditor: boolean) {
    let low = 0;
    let high = pairs.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const start = pairs[mid]! - (inEditor ? mid : 0);
      if (start < position) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  const inFile = (position: number) => position + pairsBefore(position, true);
  const inEditor = (position: number) => position - pairsBefore(position, false);
  const selectionIn = ({ anchor, head }: FieldSelection) => ({ anchor: inFile(anchor), head: inFile(head) });

  // Splice only the edited ranges, preserving untouched endings even in mixed files.
  function apply({ changes, effects }: Transaction) {
    const { loneCRs, insert } = restoredBreaks(effects);
    const separator = /\r\n?|\n/.exec(text)?.[0] ?? "\n";
    let result = "";
    let cursor = 0;
    function append(part: string) {
      // Joining a lone CR to a lone LF must still leave two breaks.
      if (result.endsWith("\r") && part.startsWith("\n")) result += "\n";
      result += part;
    }
    changes.iterChanges((from, to, _fromB, _toB, inserted) => {
      append(text.slice(cursor, inFile(from)));
      if (loneCRs.has(from) && result.endsWith("\r\n")) result = result.slice(0, -1);
      append(insert(inserted, separator));
      cursor = inFile(to);
    });
    append(text.slice(cursor));
    return result;
  }

  return { text, inEditor, inFile, selectionIn, apply };
}

// The host sends snapshots. Keep unchanged text around the selection out of
// the replacements so CodeMirror can map both the selection and local Undo.
function peerChanges(before: string, after: string, selection: FieldSelection) {
  const changes: Array<{ from: number; to: number; insert: string }> = [];
  const focus = Math.floor((selection.anchor + selection.head) / 2);

  function compare(from: number, to: number, start: number, end: number, depth: number) {
    while (from < to && start < end && before[from] === after[start]) {
      from++;
      start++;
    }
    while (from < to && start < end && before[to - 1] === after[end - 1]) {
      to--;
      end--;
    }
    if (from === to && start === end) return;

    // Split only on a unique match in both gaps. Three levels give at most
    // eight edits. Each gap tries up to six samples of at most 32 code units.
    if (depth < 3 && from < to && start < end) {
      const oldGap = before.slice(from, to);
      const newGap = after.slice(start, end);
      const center = from < focus && focus < to ? focus : Math.floor((from + to) / 2);
      for (let size = Math.min(32, oldGap.length, newGap.length); size > 0; size = Math.floor(size / 2)) {
        const offset = Math.max(0, Math.min(oldGap.length - size, center - from - Math.floor(size / 2)));
        const sample = oldGap.slice(offset, offset + size);
        const match = newGap.indexOf(sample);
        if (match < 0 || newGap.lastIndexOf(sample) !== match) continue;
        if (oldGap.indexOf(sample) !== offset || oldGap.lastIndexOf(sample) !== offset) continue;
        compare(from, from + offset, start, start + match, depth + 1);
        compare(from + offset + size, to, start + match + size, end, depth + 1);
        return;
      }
    }
    changes.push({ from, to, insert: after.slice(start, end) });
  }

  compare(0, before.length, 0, after.length, 0);
  return changes;
}

const editorAttributes = (readOnly: boolean, label: string | undefined) => [
  EditorState.readOnly.of(readOnly),
  EditorView.editable.of(!readOnly),
  EditorView.contentAttributes.of({ "aria-label": label ?? "Code", "aria-multiline": "true" }),
];

/** Edits a file's text in CodeMirror, together with `collaborators`. */
export function CodeEditor({
  fileId,
  value,
  onChange,
  onSelectionChange,
  collaborators = [],
  readOnly = false,
  "aria-label": label,
  className,
}: CodeEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const file = useRef<ReturnType<typeof fileText> | null>(null);
  const access = useRef(new Compartment());
  const latest = useRef({ onChange, onSelectionChange });

  // A suspended file switch leaves the current view editable. Publish its new callbacks only at commit.
  useLayoutEffect(() => {
    latest.current = { onChange, onSelectionChange };
  }, [onChange, onSelectionChange]);

  useLayoutEffect(() => {
    file.current = fileText(value);
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(),
          history(),
          invertedEffects.of(({ changes }) => rememberBreaks(changes, file.current!.text, file.current!.inFile)),
          drawSelection(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          theme,
          carets,
          access.current.of(editorAttributes(readOnly, label)),
          EditorView.updateListener.of((update) => {
            const typed = update.docChanged && !update.transactions.some((transaction) => transaction.annotation(outside));
            if (typed) {
              const base = file.current!;
              let next = base;
              for (const transaction of update.transactions) {
                if (transaction.docChanged) next = fileText(next.apply(transaction));
              }
              file.current = next;
              latest.current.onChange?.(file.current.text, {
                base: base.text,
                selection: file.current.selectionIn(update.state.selection.main),
              });
            } else if (update.selectionSet && !update.docChanged) {
              latest.current.onSelectionChange?.(file.current!.selectionIn(update.state.selection.main));
            }
          }),
        ],
      }),
    });
    editor.current = view;
    return () => {
      editor.current = null;
      view.destroy();
    };
  }, [fileId]);

  useLayoutEffect(() => {
    const view = editor.current!;
    if (file.current!.text !== value) {
      file.current = fileText(value);
      const now = view.state.doc.toString();
      const next = value.replace(/\r\n?/g, "\n");
      view.dispatch({
        changes: peerChanges(now, next, view.state.selection.main),
        annotations: [outside.of(true), Transaction.addToHistory.of(false)],
      });
    }
    const { inEditor } = file.current!;
    view.dispatch({
      effects: [
        setCollaborators.of(collaborators.map((person) => ({
          ...person,
          anchor: inEditor(person.anchor),
          head: inEditor(person.head),
        }))),
        access.current.reconfigure(editorAttributes(readOnly, label)),
      ],
    });
  }, [fileId, value, collaborators, readOnly, label]);

  return <div ref={host} data-slot="code-editor" className={className} />;
}
