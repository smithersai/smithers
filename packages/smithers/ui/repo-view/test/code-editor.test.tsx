// The live editors under happy-dom: `CodeEditor` is CodeMirror, which runs here without layout, and
// `LiveMarkdownEditor` renders the Markdown editor's controlled `<textarea>` fallback, as the Markdown editor's own
// tests do. e2e/coedit.spec.ts in apps/mvp drives both in Chromium.
import { afterEach, describe, expect, test } from "bun:test";
import { redo, undo } from "@codemirror/commands";
import { Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { Collaborator, FieldSelection } from "@smthrs/ui";
import { personLane } from "@smthrs/ui";
import { act, type ReactElement, startTransition, Suspense } from "react";
import { createRoot, type Root } from "react-dom/client";
import { CodeEditor, LiveMarkdownEditor } from "../src/index";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
});

async function render(element: ReactElement): Promise<void> {
  if (container === undefined) {
    container = document.createElement("div");
    document.body.appendChild(container);
  }
  root ??= createRoot(container);
  const r = root;
  await act(async () => r.render(element));
}

const view = () => EditorView.findFromDOM(container!.querySelector<HTMLElement>(".cm-editor")!)!;
const carets = () =>
  [...container!.querySelectorAll<HTMLElement>('[data-slot="collaborator-caret"]')].map((caret) => [
    caret.dataset.name,
    caret.dataset.lane,
    caret.textContent,
  ]);

const BEN: Collaborator = { id: "conn-ben", name: "ben", anchor: 2, head: 2 };

describe("CodeEditor", () => {
  test("switching ready files cannot undo the previous file's change against the new file", async () => {
    const edits: Array<[string, string, string]> = [];
    const show = (id: string, path: string, value: string) => render(
      <CodeEditor fileId={id} aria-label={path} value={value} onChange={(next, edit) => edits.push([id, next, edit.base])} />,
    );
    await show("a", "alpha.ts", "alpha");
    await act(async () => view().dispatch({ changes: { from: 0, insert: "// note\n" } }));
    await show("a", "alpha.ts", "// note\nalpha");
    await show("b", "beta.ts", "// note\nbeta");
    await act(async () => { undo(view()); });
    expect(view().state.doc.toString()).toBe("// note\nbeta");
    expect(view().contentDOM.getAttribute("aria-label")).toBe("beta.ts");
    expect(edits).toEqual([["a", "// note\nalpha", "alpha"]]);

    // Even the same path in another branch is a new document.
    await act(async () => view().dispatch({ changes: { from: 0, insert: "!" } }));
    await show("c", "beta.ts", "!// note\nbeta");
    await act(async () => { undo(view()); });
    expect(view().state.doc.toString()).toBe("!// note\nbeta");
    expect(edits.slice(1)).toEqual([["b", "!// note\nbeta", "// note\nbeta"]]);
  });

  test("a pending file switch keeps edits and selections with the visible file", async () => {
    const edits: Array<[string, string, string]> = [];
    const selections: Array<[string, number]> = [];
    let unblock!: () => void;
    const pending = new Promise<void>((resolve) => { unblock = resolve; });
    let ready = false;
    let suspended = false;
    // Suspend after the editor renders with the next file's callbacks, before React commits them.
    function Gate() {
      if (ready) return null;
      suspended = true;
      throw pending;
    }
    const scene = (id: string) => (
      <Suspense fallback={null}>
        <CodeEditor
          fileId={id}
          aria-label={id}
          value={id === "a" ? "one" : "two"}
          onChange={(next, edit) => edits.push([id, edit.base, next])}
          onSelectionChange={({ head }) => selections.push([id, head])}
        />
        {id === "b" && <Gate />}
      </Suspense>
    );
    await render(scene("a"));
    const visible = view();
    await act(async () => { startTransition(() => root!.render(scene("b"))); });
    expect(suspended).toBe(true);
    expect(view()).toBe(visible);
    expect(visible.contentDOM.getAttribute("aria-label")).toBe("a");
    await act(async () => {
      visible.dispatch({ selection: { anchor: 2 } });
      visible.dispatch({ changes: { from: 3, insert: "!" } });
    });
    expect(selections).toEqual([["a", 2]]);
    expect(edits).toEqual([["a", "one", "one!"]]);

    await act(async () => {
      ready = true;
      unblock();
      await pending;
    });
    expect(view().contentDOM.getAttribute("aria-label")).toBe("b");
    await act(async () => {
      view().dispatch({ selection: { anchor: 1 } });
      view().dispatch({ changes: { from: 3, insert: "?" } });
    });
    expect(selections).toEqual([["a", 2], ["b", 1]]);
    expect(edits).toEqual([["a", "one", "one!"], ["b", "two", "two?"]]);
  });

  test("renaming the same file and receiving a peer edit keeps local Undo and the new accessible name", async () => {
    const edits: Array<[string, string]> = [];
    const show = (name: string, value: string) => render(
      <CodeEditor fileId="a" aria-label={name} value={value} onChange={(next, edit) => edits.push([next, edit.base])} />,
    );
    await show("alpha.ts", "alpha");
    await act(async () => view().dispatch({ changes: { from: 0, insert: "!" } }));
    await show("alpha.ts", "!alpha");
    await show("renamed.ts", "!alpha peer");
    expect(view().contentDOM.getAttribute("aria-label")).toBe("renamed.ts");
    await act(async () => { undo(view()); });
    expect(view().state.doc.toString()).toBe("alpha peer");
    expect(edits).toEqual([["!alpha", "alpha"], ["alpha peer", "!alpha peer"]]);
  });

  test("keeps CRLF text, edit bases and both directions of the selection in file offsets", async () => {
    const edits: Array<[string, { readonly base: string; readonly selection: FieldSelection }]> = [];
    const selections: FieldSelection[] = [];
    const text = "a\r\nb\r\nc";
    await render(
      <CodeEditor
        value={text}
        collaborators={[{ ...BEN, anchor: 4, head: 3 }]}
        onChange={(value, edit) => edits.push([value, edit])}
        onSelectionChange={(selection) => selections.push(selection)}
      />,
    );
    expect(view().state.doc.toString()).toBe("a\nb\nc");
    expect(container!.querySelector(".sui-collaborator-selection")!.textContent).toBe("b");
    expect(edits).toEqual([]);
    await act(async () => view().dispatch({ selection: { anchor: 5, head: 2 } }));
    expect(selections).toEqual([{ anchor: 7, head: 3 }]);
    await act(async () => view().dispatch({ changes: { from: 3, insert: "!" }, selection: { anchor: 4 } }));
    await act(async () => view().dispatch({ changes: { from: 4, insert: "\n" }, selection: { anchor: 5 } }));
    expect(edits).toEqual([
      ["a\r\nb!\r\nc", { base: text, selection: { anchor: 5, head: 5 } }],
      ["a\r\nb!\r\n\r\nc", { base: "a\r\nb!\r\nc", selection: { anchor: 7, head: 7 } }],
    ]);
  });

  test("maps a remote CRLF edit and accepts an endings-only update without echoing either", async () => {
    const edits: Array<[string, string]> = [];
    const onChange = (value: string, { base }: { base: string }) => void edits.push([value, base]);
    await render(<CodeEditor value={"a\nb"} onChange={onChange} />);
    await act(async () => view().dispatch({ selection: { anchor: 2, head: 3 } }));
    await render(<CodeEditor value={"x\r\na\r\nb"} onChange={onChange} />);
    const mixed = "x\na\r\nb";
    await render(<CodeEditor value={mixed} onChange={onChange} />);
    expect(view().state.doc.toString()).toBe("x\na\nb");
    expect([view().state.selection.main.anchor, view().state.selection.main.head]).toEqual([4, 5]);
    expect(edits).toEqual([]);
    await act(async () => view().dispatch({ changes: [{ from: 0, insert: ">" }, { from: 4, to: 5, insert: "B" }] }));
    expect(edits).toEqual([[">x\na\r\nB", mixed]]);
  });

  test("keeps two breaks when deleting the text between a lone CR and a lone LF", async () => {
    const edits: string[] = [];
    await render(<CodeEditor value={"a\rb\nc"} onChange={(value) => edits.push(value)} />);
    await act(async () => view().dispatch({ changes: { from: 2, to: 3 } }));
    expect(edits).toEqual(["a\r\n\nc"]);
  });

  for (const [initial, from, joined, restoredHead] of [
    ["a\r\nb", 1, "ab", 3],
    ["a\nb\r\nc", 3, "a\nbc", 5],
    ["a\r\nb\nc", 3, "a\r\nbc", 5],
    ["a\nb\rc", 3, "a\nbc", 4],
  ] as const) {
    test(`undo and redo restore the exact break and file offsets in ${JSON.stringify(initial)}`, async () => {
      const edits: Array<[string, string, FieldSelection]> = [];
      const show = (value: string) => render(
        <CodeEditor fileId="a" value={value} onChange={(next, edit) => edits.push([next, edit.base, edit.selection])} />,
      );
      await show(initial);
      await act(async () => {
        view().dispatch({ selection: { anchor: from + 1 } });
        view().dispatch({ changes: { from, to: from + 1 }, selection: { anchor: from } });
      });
      await show(joined);
      await act(async () => { expect(undo(view())).toBe(true); });
      const joinedHead = restoredHead - (initial.length - joined.length);
      const deletion = [joined, initial, { anchor: joinedHead, head: joinedHead }];
      expect(edits).toEqual([deletion, [initial, joined, { anchor: restoredHead, head: restoredHead }]]);
      await show(initial);
      await act(async () => { expect(redo(view())).toBe(true); });
      expect(edits[2]).toEqual(deletion);
    });
  }

  test("restores mixed replacements through a peer prefix and keeps the original insertion on redo", async () => {
    const edits: Array<[string, string]> = [];
    const show = (value: string) => render(
      <CodeEditor fileId="a" value={value} onChange={(next, edit) => edits.push([next, edit.base])} />,
    );
    const initial = "a\nb\r\nc\rd\nz";
    const changed = "a\nb!\n?d\nz";
    const prefix = "peer\r\n";
    await show(initial);
    await act(async () => view().dispatch({ changes: { from: 3, to: 6, insert: "!\n?" } }));
    await show(changed);
    await show(prefix + changed);
    await act(async () => { expect(undo(view())).toBe(true); });
    await show(prefix + initial);
    await act(async () => { expect(redo(view())).toBe(true); });
    expect(edits).toEqual([
      [changed, initial],
      [prefix + initial, prefix + changed],
      [prefix + changed, prefix + initial],
    ]);
  });

  test("a grouped forward delete restores each break in source order", async () => {
    const edits: string[] = [];
    await render(<CodeEditor value={"a\r\n\nb"} onChange={(next) => edits.push(next)} />);
    await act(async () => {
      for (const time of [100, 101]) {
        view().dispatch({ changes: { from: 1, to: 2 }, userEvent: "delete.forward", annotations: Transaction.time.of(time) });
      }
      expect(undo(view())).toBe(true);
      expect(redo(view())).toBe(true);
    });
    expect(edits).toEqual(["a\nb", "ab", "a\r\n\nb", "ab"]);
  });

  test("a peer prefix between grouped backspaces moves both restored breaks together", async () => {
    const edits: string[] = [];
    const show = (value: string) => render(<CodeEditor value={value} onChange={(next) => edits.push(next)} />);
    const backspace = (from: number, time: number) => view().dispatch({
      changes: { from, to: from + 1 }, userEvent: "delete.backward", annotations: Transaction.time.of(time),
    });
    await show("a\n\r\nb");
    await act(async () => backspace(2, 100));
    await show("peer\na\nb");
    await act(async () => {
      backspace(6, 101);
      expect(undo(view())).toBe(true);
      expect(redo(view())).toBe(true);
    });
    expect(edits).toEqual(["a\nb", "peer\nab", "peer\na\n\r\nb", "peer\nab"]);
  });

  test("undo reverses the extra LF needed when a deletion joins a lone CR to a lone LF", async () => {
    const edits: string[] = [];
    await render(<CodeEditor value={"a\rb\nc"} onChange={(next) => edits.push(next)} />);
    await act(async () => {
      view().dispatch({ changes: { from: 2, to: 3 } });
      expect(undo(view())).toBe(true);
      expect(redo(view())).toBe(true);
    });
    expect(edits).toEqual(["a\r\n\nc", "a\rb\nc", "a\r\n\nc"]);
  });

  test("a peer prefix moves the lone CR boundary before an inserted LF", async () => {
    const edits: string[] = [];
    const show = (value: string) => render(<CodeEditor value={value} onChange={(next) => edits.push(next)} />);
    await show("a\nb\rc");
    await act(async () => view().dispatch({ changes: { from: 4, insert: "\nX" } }));
    expect(edits).toEqual(["a\nb\r\n\nXc"]);
    await show("P\na\nb\r\n\nXc");
    await act(async () => {
      expect(undo(view())).toBe(true);
      expect(redo(view())).toBe(true);
    });
    expect(edits.slice(1)).toEqual(["P\na\nb\rc", "P\na\nb\r\n\nXc"]);
  });

  test("short edits round-trip across every combination of three line endings", async () => {
    const endings = ["\n", "\r\n", "\r"];
    const plain = "a\nb\nc\nd";
    // 27 documents, 36 edit ranges and 6 replacements, excluding no-ops.
    for (const a of endings) for (const b of endings) for (const c of endings) {
      const initial = "a" + a + "b" + b + "c" + c + "d";
      const edits: string[] = [];
      await render(<CodeEditor fileId={initial} value={initial} onChange={(next) => edits.push(next)} />);
      const editor = view();
      await act(async () => {
        for (let from = 0; from <= plain.length; from++) {
          for (let to = from; to <= plain.length; to++) {
            for (const insert of ["", "x", "\n", "\nx", "x\n", "\n\n"]) {
              if (from === to && !insert) continue;
              edits.length = 0;
              editor.dispatch({ changes: { from, to, insert } });
              const changed = edits[0]!;
              expect(changed.replace(/\r\n?/g, "\n")).toBe(plain.slice(0, from) + insert + plain.slice(to));
              expect(undo(editor) && redo(editor) && undo(editor)).toBe(true);
              expect(edits).toEqual([changed, initial, changed, initial]);
            }
          }
        }
      });
    }
  }, 60_000);

  test("a peer edit on each side maps a backward selection and keeps local Undo and Redo", async () => {
    const edits: Array<[string, string]> = [];
    const show = (value: string) => render(
      <CodeEditor fileId="a" value={value} onChange={(next, edit) => edits.push([next, edit.base])} />,
    );
    const initial = "left\ncenter\nright";
    const local = "left\ncen!ter\nright";
    const peer = "P\nleft\ncen!ter\nright\nQ";
    const undone = "P\nleft\ncenter\nright\nQ";
    await show(initial);
    await act(async () => view().dispatch({ changes: { from: 8, insert: "!" } }));
    await show(local);
    await act(async () => view().dispatch({ selection: { anchor: 10, head: 6 } }));
    await show(peer);
    expect(view().state.doc.toString()).toBe(peer);
    expect([view().state.selection.main.anchor, view().state.selection.main.head]).toEqual([12, 8]);
    expect(edits).toEqual([[local, initial]]);

    await act(async () => { expect(undo(view())).toBe(true); });
    expect(view().state.doc.toString()).toBe(undone);
    await show(undone);
    await act(async () => { expect(redo(view())).toBe(true); });
    expect(view().state.doc.toString()).toBe(peer);
    expect(edits).toEqual([[local, initial], [undone, peer], [peer, undone]]);
  });

  test("maps local history outside the selection through several inline peer edits", async () => {
    const edits: Array<[string, string]> = [];
    const show = (value: string) => render(
      <CodeEditor value={value} onChange={(next, edit) => edits.push([next, edit.base])} />,
    );
    const initial = "A first B middle C last D";
    const local = "A first! B middle C last? D";
    const peer = "AA first! BB middle CC last? DD";
    const undone = "AA first BB middle CC last DD";
    await show(initial);
    await act(async () => view().dispatch({ changes: [{ from: 7, insert: "!" }, { from: 23, insert: "?" }] }));
    await show(local);
    await act(async () => view().dispatch({ selection: { anchor: 11, head: 17 } }));
    await show(peer);
    expect(view().state.doc.toString()).toBe(peer);
    expect([view().state.selection.main.anchor, view().state.selection.main.head]).toEqual([13, 19]);
    await act(async () => { expect(undo(view())).toBe(true); });
    expect(view().state.doc.toString()).toBe(undone);
    expect(edits).toEqual([[local, initial], [undone, peer]]);
  });

  test("uses the surrounding text to keep a caret on the right occurrence of a repeated token", async () => {
    const repeated = "same ".repeat(1024);
    const body = repeated + "[same] " + repeated;
    const initial = "old " + body + "tail";
    const peer = "new prefix " + body + "new suffix";
    const edits: string[] = [];
    const show = (value: string) => render(<CodeEditor value={value} onChange={(next) => edits.push(next)} />);
    await show(initial);
    await act(async () => view().dispatch({ selection: { anchor: initial.indexOf("[same]") + 3 } }));
    await show(peer);
    expect(view().state.doc.toString()).toBe(peer);
    expect(view().state.selection.main.head).toBe(peer.indexOf("[same]") + 3);
    expect(edits).toEqual([]);
  });

  test("says what the person typed, with the text it was typed on and the selection after", async () => {
    const edits: Array<[string, { readonly base: string; readonly selection: FieldSelection }]> = [];
    const selections: Array<FieldSelection> = [];
    await render(
      <CodeEditor
        value="hello"
        aria-label="README"
        onChange={(value, edit) => edits.push([value, edit])}
        onSelectionChange={(selection) => selections.push(selection)}
      />,
    );
    expect(view().state.doc.toString()).toBe("hello");
    expect(view().contentDOM.getAttribute("aria-label")).toBe("README");
    await act(async () => view().dispatch({ changes: { from: 5, insert: "!" }, selection: { anchor: 6 } }));
    expect(edits).toEqual([["hello!", { base: "hello", selection: { anchor: 6, head: 6 } }]]);
    await act(async () => view().dispatch({ selection: { anchor: 4, head: 1 } }));
    expect(selections).toEqual([{ anchor: 4, head: 1 }]);
  });

  test("takes a value from outside as one change that moves the person's selection, and never echoes it", async () => {
    const edits: Array<string> = [];
    const onChange = (value: string) => void edits.push(value);
    await render(<CodeEditor value="hello world" onChange={onChange} />);
    await act(async () => view().dispatch({ selection: { anchor: 6, head: 11 } }));
    await render(<CodeEditor value=">> hello world" onChange={onChange} />);
    expect(view().state.doc.toString()).toBe(">> hello world");
    expect([view().state.selection.main.anchor, view().state.selection.main.head]).toEqual([9, 14]);
    // A value the editor already shows changes nothing.
    await render(<CodeEditor value=">> hello world" onChange={onChange} />);
    expect(edits).toEqual([]);
  });

  test("draws everyone else's carets and selections in their colors, flagged with their names, and moves them", async () => {
    await render(<CodeEditor value="hello world" collaborators={[BEN]} />);
    expect(carets()).toEqual([["ben", String(personLane("conn-ben")), "ben"]]);
    await render(<CodeEditor value="hello world" collaborators={[{ ...BEN, anchor: 0, head: 5 }]} />);
    expect(container!.querySelector(".sui-collaborator-selection")!.textContent).toBe("hello");
    expect(container!.querySelector<HTMLElement>(".sui-collaborator-selection")!.dataset.lane).toBe(String(personLane("conn-ben")));
    // The same carets again redraw nothing; a place past the end stays at the end.
    await render(<CodeEditor value="hello world" collaborators={[{ ...BEN, anchor: 0, head: 5 }]} />);
    await render(<CodeEditor value="hello world" collaborators={[{ ...BEN, anchor: 99, head: 99 }]} />);
    expect(carets()).toEqual([["ben", String(personLane("conn-ben")), "ben"]]);
    // Typing before a caret carries it along until the host sends where it is.
    await act(async () => view().dispatch({ changes: { from: 0, insert: "> " } }));
    expect(carets()).toHaveLength(1);
    await render(<CodeEditor value="hello world" collaborators={[]} />);
    expect(carets()).toEqual([]);
  });

  test("read-only shows the text without letting the person change it", async () => {
    await render(<CodeEditor value="read me" readOnly />);
    expect(view().contentDOM.getAttribute("contenteditable")).toBe("false");
    await render(<CodeEditor value="read me" />);
    expect(view().contentDOM.getAttribute("contenteditable")).toBe("true");
  });
});

describe("LiveMarkdownEditor", () => {
  test("takes a value from outside without echoing it, and says what the person typed and on what", async () => {
    const edits: Array<[string, string]> = [];
    const onChange = (markdown: string, { base }: { readonly base: string }) => void edits.push([markdown, base]);
    await render(<LiveMarkdownEditor value="# Title" fallback aria-label="README.md" onChange={onChange} />);
    const field = () => container!.querySelector("textarea")!;
    expect(field().value).toBe("# Title");
    await render(<LiveMarkdownEditor value={"# Title\n\nPeer"} fallback aria-label="README.md" onChange={onChange} />);
    expect(field().value).toBe("# Title\n\nPeer");
    expect(edits).toEqual([]);
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(field(), "# Title\n\nPeer and me");
      field().dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(edits).toEqual([["# Title\n\nPeer and me", "# Title\n\nPeer"]]);
  });

  test("works without a listener", async () => {
    await render(<LiveMarkdownEditor value="x" fallback />);
    await act(async () => {
      const field = container!.querySelector("textarea")!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "xy");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container!.querySelector("textarea")!.value).toBe("xy");
  });
});
