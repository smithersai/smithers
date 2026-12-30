// The live editors under happy-dom: `CodeEditor` is CodeMirror, which runs here without layout, and
// `LiveMarkdownEditor` renders the Markdown editor's controlled `<textarea>` fallback, as the Markdown editor's own
// tests do. e2e/coedit.spec.ts in apps/mvp drives both in Chromium.
import { afterEach, describe, expect, test } from "bun:test";
import { undo } from "@codemirror/commands";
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
