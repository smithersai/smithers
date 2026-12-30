/** @jsxImportSource react */
// The WYSIWYG half of the markdown-editor adapter.
//
// happy-dom computes no layout, so `supportsRichTextEditing()` is false here
// and the component would otherwise always render its textarea. These tests
// drive the real path by supplying `fallback={false}`. The fence and heading
// test mounts Crepe. The other tests supply a stub
// `loadEditor`, which is the seam that replaced the old user-agent sniff:
// listener wiring, echo suppression, readonly, reseed, teardown and the
// failure path are all reachable without the ProseMirror runtime.
import { afterEach, describe, expect, test } from "bun:test";
import { act, createRef, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  MARKDOWN_EDITOR_STYLE_ATTR,
  MarkdownEditor,
  type MarkdownEditorError,
  type MarkdownEditorHandle,
  type MarkdownEditorModule,
  supportsRichTextEditing,
} from "../src/index";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement | undefined;
let root: Root | undefined;

afterEach(async () => {
  if (root) {
    const mounted = root;
    await act(async () => mounted.unmount());
    root = undefined;
  }
  container?.remove();
  container = undefined;
  document.querySelectorAll(`style[${MARKDOWN_EDITOR_STYLE_ATTR}]`).forEach((el) => el.remove());
});

async function render(element: ReactElement): Promise<void> {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const mounted = root;
  await act(async () => mounted.render(element));
}

async function rerender(element: ReactElement): Promise<void> {
  const mounted = root;
  if (!mounted) throw new Error("nothing rendered yet");
  await act(async () => mounted.render(element));
}

function host(): HTMLElement {
  const el = container?.querySelector<HTMLElement>('[data-testid="markdown-editor"]');
  if (!el) throw new Error("markdown editor not found");
  return el;
}

/** A recording stand-in for the pieces of Crepe this adapter drives. */
function stubEditor() {
  const created: string[] = [];
  const destroyed: string[] = [];
  const readonlyCalls: boolean[] = [];
  const replaced: string[] = [];
  let emit: ((markdown: string) => void) | undefined;
  let immediate: ((markdown: string) => void) | undefined;
  let liveMarkdown = "";

  const module = {
    Crepe: class {
      readonly editor = {
        action: (command: unknown) => {
          // `replaceAll` returns a tagged command; running it re-emits the
          // document exactly as Milkdown does, which is the echo under test.
          const markdown = (command as { markdown: string }).markdown;
          liveMarkdown = markdown;
          replaced.push(markdown);
          immediate?.(markdown);
          emit?.(markdown);
          return undefined;
        },
      };
      constructor(readonly options: { root: HTMLElement; defaultValue: string }) {
        liveMarkdown = options.defaultValue;
        created.push(options.defaultValue);
      }
      getMarkdown() {
        return liveMarkdown;
      }
      on(configure: (listener: { markdownUpdated: (handler: (ctx: unknown, md: string) => void) => void }) => void) {
        configure({
          markdownUpdated: (handler) => {
            emit = (markdown) => handler(undefined, markdown);
          },
        });
      }
      async create() {
        this.options.root.append(document.createElement("div"));
      }
      async destroy() {
        destroyed.push(this.options.defaultValue);
      }
      setReadonly(readOnly: boolean) {
        readonlyCalls.push(readOnly);
      }
    },
    replaceAll: (markdown: string) => ({ markdown }),
    listenImmediately: (_editor, handler) => {
      immediate = handler;
    },
  } satisfies MarkdownEditorModule;

  return {
    module,
    created,
    destroyed,
    readonlyCalls,
    replaced,
    load: async () => module,
    typeInEditor: (markdown: string) => {
      liveMarkdown = markdown;
      immediate?.(markdown);
      emit?.(markdown);
    },
    emitDebounced: (markdown: string) => emit?.(markdown),
    changeWithoutEmit: (markdown: string) => {
      liveMarkdown = markdown;
      immediate?.(markdown);
    },
  };
}

describe("supportsRichTextEditing", () => {
  test("reports false where the document computes no layout", () => {
    // happy-dom measures every element as 0x0. A real browser reports the
    // probe's 20x20, which is exactly the capability ProseMirror needs.
    expect(supportsRichTextEditing()).toBe(false);
  });
});

describe("MarkdownEditor (WYSIWYG path)", () => {
  test("mounts the real editor, seeded with the current markdown", async () => {
    const stub = stubEditor();
    await render(<MarkdownEditor value="# seed" fallback={false} loadEditor={stub.load} />);

    expect(host().getAttribute("data-mode")).toBe("wysiwyg");
    expect(stub.created).toEqual(["# seed"]);
    expect(stub.readonlyCalls).toEqual([false]);
  });

  test("a local edit inside the editor reaches onChange and getMarkdown", async () => {
    const stub = stubEditor();
    const changes: string[] = [];
    let handle: MarkdownEditorHandle | null = null;
    await render(
      <MarkdownEditor
        ref={(h) => {
          handle = h;
        }}
        value="start"
        fallback={false}
        loadEditor={stub.load}
        onChange={(markdown) => changes.push(markdown)}
      />,
    );

    await act(async () => stub.typeInEditor("start and more"));
    expect(changes).toEqual(["start and more"]);
    expect((handle as unknown as MarkdownEditorHandle).getMarkdown()).toBe("start and more");
  });

  test("publishes a ProseMirror input before Milkdown's debounced callback emits it", async () => {
    const stub = stubEditor();
    const changes: string[] = [];
    await render(<MarkdownEditor value="start" fallback={false} loadEditor={stub.load} onChange={(markdown) => changes.push(markdown)} />);

    stub.changeWithoutEmit("visible before debounce");
    expect(changes).toEqual(["visible before debounce"]);

    await act(async () => stub.typeInEditor("visible before debounce"));
    expect(changes).toEqual(["visible before debounce"]);
  });

  test("setMarkdown replaces the document and suppresses the resulting echo", async () => {
    const stub = stubEditor();
    const changes: string[] = [];
    let handle: MarkdownEditorHandle | null = null;
    await render(
      <MarkdownEditor
        ref={(h) => {
          handle = h;
        }}
        value="one"
        fallback={false}
        loadEditor={stub.load}
        onChange={(markdown) => changes.push(markdown)}
      />,
    );

    const api = handle as unknown as MarkdownEditorHandle;
    await act(async () => api.setMarkdown("two"));
    expect(stub.replaced).toEqual(["two"]);
    expect(api.getMarkdown()).toBe("two");
    // The replaceAll echo must NOT loop back out as a local edit.
    expect(changes).toEqual([]);

    // A genuine edit after the echo window still reports.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      stub.typeInEditor("three");
    });
    expect(changes).toEqual(["three"]);
  });

  test("a delayed local snapshot cannot overwrite a newer peer document", async () => {
    const stub = stubEditor();
    const changes: string[] = [];
    let handle: MarkdownEditorHandle | null = null;
    await render(<MarkdownEditor ref={(value) => { handle = value; }} value="start"
      fallback={false} loadEditor={stub.load} onChange={(markdown) => changes.push(markdown)} />);
    const api = handle as unknown as MarkdownEditorHandle;

    stub.changeWithoutEmit("local draft");
    await act(async () => api.setMarkdown("peer before\n\nlocal draft\n\npeer after"));
    // Milkdown's delayed listener retains the last local transaction because
    // external transactions have addToHistory=false. Deliver that snapshot
    // after the old timer-based suppression window has ended.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    stub.emitDebounced("local draft");
    expect(changes).toEqual(["local draft"]);
    expect(api.getMarkdown()).toBe("peer before\n\nlocal draft\n\npeer after");

    // A stale callback must not poison the comparison used by setMarkdown.
    await act(async () => api.setMarkdown("local draft"));
    expect(api.getMarkdown()).toBe("local draft");
    expect(changes).toEqual(["local draft"]);
  });

  test("a local edit immediately after a peer replacement is published", async () => {
    const stub = stubEditor();
    const changes: string[] = [];
    let handle: MarkdownEditorHandle | null = null;
    await render(<MarkdownEditor ref={(value) => { handle = value; }} value="start"
      fallback={false} loadEditor={stub.load} onChange={(markdown) => changes.push(markdown)} />);
    await act(async () => {
      (handle as unknown as MarkdownEditorHandle).setMarkdown("peer content");
      stub.changeWithoutEmit("peer content and local input");
    });
    expect(changes).toEqual(["peer content and local input"]);
  });

  test("readOnly is applied to the editor and re-applied when it changes", async () => {
    const stub = stubEditor();
    const view = (readOnly: boolean): ReactElement => (
      <MarkdownEditor value="frozen" readOnly={readOnly} fallback={false} loadEditor={stub.load} />
    );
    await render(view(true));
    expect(stub.readonlyCalls).toEqual([true]);

    await rerender(view(false));
    expect(stub.readonlyCalls).toEqual([true, false]);
    // Toggling editability rebuilds the editor, and the old one is torn down.
    expect(stub.destroyed.length).toBe(1);
  });

  test("resetKey rebuilds the editor seeded with the new value", async () => {
    const stub = stubEditor();
    const view = (value: string, resetKey: number): ReactElement => (
      <MarkdownEditor value={value} resetKey={resetKey} fallback={false} loadEditor={stub.load} />
    );
    await render(view("alpha", 0));
    expect(stub.created).toEqual(["alpha"]);

    // Same key, new value: live edits are never clobbered.
    await rerender(view("beta", 0));
    expect(stub.created).toEqual(["alpha"]);

    await rerender(view("gamma", 1));
    expect(stub.created).toEqual(["alpha", "gamma"]);
  });

  test("unmounting destroys the editor", async () => {
    const stub = stubEditor();
    await render(<MarkdownEditor value="bye" fallback={false} loadEditor={stub.load} />);
    const mounted = root!;
    root = undefined;
    await act(async () => mounted.unmount());
    expect(stub.destroyed).toEqual(["bye"]);
  });
});

describe("MarkdownEditor scrollToLine (WYSIWYG path)", () => {
  /** A stub whose create() renders the seed's headings the way ProseMirror would. */
  const headingStub = () => {
    const stub = stubEditor();
    const Base = stub.module.Crepe;
    stub.module = {
      ...stub.module,
      Crepe: class extends Base {
        override async create() {
          const editor = document.createElement("div");
          editor.className = "ProseMirror";
          editor.setAttribute("contenteditable", "true");
          editor.tabIndex = 0;
          this.options.root.append(editor);
          for (const line of this.options.defaultValue.split("\n")) {
            const match = /^(#{1,6})\s+(.*)$/.exec(line);
            if (!match) continue;
            const heading = document.createElement(`h${match[1]!.length}`);
            heading.textContent = match[2]!;
            this.options.root.append(heading);
          }
        }
      },
    };
    return { ...stub, load: async () => stub.module };
  };

  test("renaming a file updates and clears the existing editor's accessible name", async () => {
    const stub = headingStub();
    const props = { value: "# Page", resetKey: "file", fallback: false, loadEditor: stub.load };
    await render(<MarkdownEditor {...props} aria-label="old.md" />);
    const editor = host().querySelector<HTMLElement>(".ProseMirror")!;
    expect(editor.getAttribute("aria-label")).toBe("old.md");

    await rerender(<MarkdownEditor {...props} aria-label="new.md" />);
    expect(host().querySelector(".ProseMirror")).toBe(editor);
    expect(editor.getAttribute("aria-label")).toBe("new.md");

    const code = document.createElement("div");
    code.setAttribute("role", "textbox");
    await act(async () => { editor.append(code) });
    expect(code.getAttribute("aria-label")).toBe("Code");
    expect(editor.getAttribute("aria-label")).toBe("new.md");

    await rerender(<MarkdownEditor {...props} />);
    expect(host().querySelector(".ProseMirror")).toBe(editor);
    expect(editor.hasAttribute("aria-label")).toBe(false);
    await act(async () => { editor.append(document.createElement("p")) });
    expect(editor.hasAttribute("aria-label")).toBe(false);
    expect(code.getAttribute("aria-label")).toBe("Code");
    expect(stub.created).toEqual(["# Page"]);
  });

  test("initialLine waits for ready and runs once per reset with accessible content", async () => {
    const stub = headingStub();
    let resolveLoad!: (module: MarkdownEditorModule) => void;
    const pending = new Promise<MarkdownEditorModule>(resolve => { resolveLoad = resolve });
    const seen: string[] = [];
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function () { seen.push(this.textContent ?? "") };
    const view = (key: string) => <MarkdownEditor value={"# Page\n\n## Target"} resetKey={key} initialLine={3} readOnly aria-label="Page" fallback={false} loadEditor={() => pending} />;
    try {
      await render(view("a"));
      expect(seen).toEqual([]);
      await act(async () => { resolveLoad(stub.module); await pending });
      expect(seen).toEqual(["Target"]);
      expect(host().querySelector(".ProseMirror")?.getAttribute("aria-label")).toBe("Page");
      expect(host().querySelector(".ProseMirror")?.getAttribute("aria-readonly")).toBe("true");
      await rerender(view("a"));
      const lateCode = document.createElement("div");
      lateCode.setAttribute("role", "textbox");
      const writes: MutationRecord[] = [];
      const recorder = new MutationObserver(records => writes.push(...records));
      recorder.observe(lateCode, { attributes: true });
      await act(async () => { host().append(lateCode) });
      expect(lateCode.getAttribute("aria-label")).toBe("Code");
      expect(lateCode.getAttribute("aria-readonly")).toBe("true");
      await act(async () => { host().append(document.createElement("p")) });
      expect(writes).toHaveLength(2);
      recorder.disconnect();
      expect(seen).toEqual(["Target"]);
      await rerender(view("b"));
      expect(seen).toEqual(["Target", "Target"]);
    } finally { HTMLElement.prototype.scrollIntoView = original }
  });

  test("brings the nearest heading at or above the line into view, the nth among equal texts", async () => {
    const stub = headingStub();
    const seen: HTMLElement[] = [];
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      seen.push(this);
    };
    try {
      let handle: MarkdownEditorHandle | null = null;
      await render(
        <MarkdownEditor
          ref={(h) => {
            handle = h;
          }}
          value={"# Plans\n\ntext\n\n## Next\n\nmore\n\n## Next\n\nlast"}
          fallback={false}
          loadEditor={stub.load}
        />,
      );
      expect(host().getAttribute("data-mode")).toBe("wysiwyg");
      expect(handle!.scrollToLine(9)).toBe(true);
      expect(document.activeElement).toBe(host().querySelector('[contenteditable="true"]'));
      expect(handle!.scrollToLine(7)).toBe(true);
      expect(handle!.scrollToLine(1)).toBe(true);
      const rendered = [...host().querySelectorAll("h2")];
      expect(rendered).toHaveLength(2);
      expect(seen).toHaveLength(3);
      expect(seen.map(heading => heading.textContent)).toEqual(["Next", "Next", "Plans"]);
      expect(seen[0]).toBe(rendered[1]);
      expect(seen[1]).toBe(rendered[0]);
      expect(seen[2]).toBe(host().querySelector("h1")!);
      expect(handle!.scrollToLine(12)).toBe(false);
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  test("Crepe navigation preserves literal hashes and ignores headings inside code fences", async () => {
    const source = [
      "# C#",
      "# C",
      "````md",
      "```",
      "# C#",
      "~~~~",
      "# C#",
      "```` text",
      "# C#",
      "    ````",
      "# C#",
      "   ````` \t",
      "  # C# ###",
      "~~~",
      "```",
      "# C",
      "~~~",
      "# C#",
    ];
    const handle = createRef<MarkdownEditorHandle>();
    let failure: unknown;
    await render(
      <MarkdownEditor
        ref={handle}
        value={source.join("\r\n")}
        readOnly
        fallback={false}
        onError={error => { failure = error.cause; }}
      />,
    );
    const deadline = Date.now() + 4_000;
    while (!host().querySelector('.ProseMirror[aria-readonly="true"]')) {
      if (failure) throw failure;
      if (Date.now() > deadline) throw new Error("Crepe never became ready");
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    }
    const rendered = [...host().querySelectorAll<HTMLElement>(".ProseMirror h1")];
    expect(rendered.map(heading => heading.textContent)).toEqual(["C#", "C", "C#", "C#"]);
    const seen: HTMLElement[] = [];
    for (const heading of rendered) heading.scrollIntoView = () => { seen.push(heading); };
    const expectJump = (line: number, index: number) => {
      expect(handle.current!.scrollToLine(line)).toBe(true);
      expect(seen).toHaveLength(1);
      expect(rendered.indexOf(seen.pop()!)).toBe(index);
    };
    expectJump(1, 0);
    for (let line = 2; line <= 12; line++) expectJump(line, 1);
    for (let line = 13; line <= 17; line++) expectJump(line, 2);
    expectJump(18, 3);
  });

  test("a heading line built to backtrack resolves at once", async () => {
    const stub = headingStub();
    const seen: string[] = [];
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      seen.push(`${this.tagName.toLowerCase()}:${this.textContent}`);
    };
    try {
      let handle: MarkdownEditorHandle | null = null;
      // Spaces then a lone carriage return: a pattern whose quantifiers overlap backtracks cubically here, for
      // tens of seconds at this length.
      const hostile = `# x${" ".repeat(3_000)}\ry`;
      await render(
        <MarkdownEditor ref={(h) => { handle = h; }} value={`# Top\n\n${hostile}\n\n## Below`} fallback={false} loadEditor={stub.load} />,
      );
      const started = performance.now();
      expect(handle!.scrollToLine(5)).toBe(true);
      expect(performance.now() - started).toBeLessThan(1_000);
      expect(seen).toEqual(["h2:Below"]);
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });

  test("a line above every heading scrolls the host to the top; nothing scrolls before the editor is ready", async () => {
    const stub = headingStub();
    let handle: MarkdownEditorHandle | null = null;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await render(
      <MarkdownEditor
        ref={(h) => {
          handle = h;
        }}
        value={"intro\n\n# Plans"}
        fallback={false}
        loadEditor={async () => {
          await gate;
          return stub.module;
        }}
      />,
    );
    expect(handle!.scrollToLine(1)).toBe(false);
    await act(async () => {
      release?.();
      await Promise.resolve();
    });
    expect(host().getAttribute("data-mode")).toBe("wysiwyg");
    host().scrollTop = 40;
    expect(handle!.scrollToLine(1)).toBe(true);
    expect(host().scrollTop).toBe(0);
  });
});

describe("MarkdownEditor failure reporting", () => {
  test("a rejecting loader falls back to the seeded textarea and reports the cause", async () => {
    const cause = new Error("chunk 404");
    const errors: MarkdownEditorError[] = [];
    await render(
      <MarkdownEditor
        value="# still editable"
        fallback={false}
        loadEditor={async () => {
          throw cause;
        }}
        onError={(error) => errors.push(error)}
      />,
    );

    const el = host();
    expect(el.tagName).toBe("TEXTAREA");
    expect(el.getAttribute("data-mode")).toBe("failed");
    expect((el as HTMLTextAreaElement).value).toBe("# still editable");
    expect(errors).toEqual([{ code: "editor-load-failed", cause }]);
  });

  test("an editor that loads but cannot start reports editor-create-failed", async () => {
    const cause = new Error("no view");
    const errors: MarkdownEditorError[] = [];
    const module: MarkdownEditorModule = {
      Crepe: class {
        readonly editor = { action: () => undefined };
        constructor(readonly options: { root: HTMLElement; defaultValue: string }) {}
        on() {}
        async create() {
          throw cause;
        }
        async destroy() {}
        setReadonly() {}
      } as unknown as MarkdownEditorModule["Crepe"],
      replaceAll: (markdown: string) => ({ markdown }),
      listenImmediately: () => {},
    };

    await render(
      <MarkdownEditor
        value="seed"
        fallback={false}
        loadEditor={async () => module}
        onError={(error) => errors.push(error)}
      />,
    );

    expect(host().getAttribute("data-mode")).toBe("failed");
    expect(errors).toEqual([{ code: "editor-create-failed", cause }]);
  });

  test("a new resetKey retries after a failure", async () => {
    const cause = new Error("chunk 404");
    const stub = stubEditor();
    let failNext = true;
    const view = (resetKey: number): ReactElement => (
      <MarkdownEditor
        value={`document ${resetKey}`}
        resetKey={resetKey}
        fallback={false}
        loadEditor={async () => {
          if (failNext) throw cause;
          return stub.module;
        }}
      />
    );

    await render(view(0));
    expect(host().getAttribute("data-mode")).toBe("failed");

    failNext = false;
    await rerender(view(1));
    expect(host().getAttribute("data-mode")).toBe("wysiwyg");
    expect(stub.created).toEqual(["document 1"]);
  });
});

describe("MarkdownEditor links", () => {
  /** Render a rendered-document link inside the editor host, as Crepe's link mark does. */
  const renderedLink = (href: string): HTMLAnchorElement => {
    const anchor = document.createElement("a");
    anchor.setAttribute("href", href);
    anchor.textContent = href;
    host().firstElementChild!.append(anchor);
    return anchor;
  };
  const click = (anchor: HTMLAnchorElement, init: MouseEventInit = {}): MouseEvent => {
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, ...init });
    anchor.dispatchEvent(event);
    return event;
  };

  test("a link the host claims reaches onLinkClick with its source href and never navigates", async () => {
    const stub = stubEditor();
    const opened: string[] = [];
    await render(<MarkdownEditor value="[LICENSE](LICENSE)" readOnly fallback={false} loadEditor={stub.load}
      onLinkClick={(href) => { opened.push(href); return true; }} />);

    const event = click(renderedLink("LICENSE"));
    expect(opened).toEqual(["LICENSE"]);
    expect(event.defaultPrevented).toBe(true);
    // A modified click would open the same app-relative URL in a new tab.
    expect(click(renderedLink("docs/"), { metaKey: true }).defaultPrevented).toBe(true);
    expect(opened).toEqual(["LICENSE", "docs/"]);
  });

  test("a right click leaves the link to the browser's menu; a middle click follows it", async () => {
    const stub = stubEditor();
    const opened: string[] = [];
    await render(<MarkdownEditor value="[guide](docs/guide.md)" readOnly fallback={false} loadEditor={stub.load}
      onLinkClick={(href) => { opened.push(href); return true; }} />);
    const auxClick = (button: number): boolean => {
      const event = new MouseEvent("auxclick", { bubbles: true, cancelable: true, button });
      renderedLink("docs/guide.md").dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(auxClick(2)).toBe(false);
    expect(opened).toEqual([]);
    expect(auxClick(1)).toBe(true);
    expect(opened).toEqual(["docs/guide.md"]);
  });

  test("a script, data or other unsafe scheme never navigates and never reaches the host", async () => {
    const stub = stubEditor();
    const opened: string[] = [];
    await render(<MarkdownEditor value="x" readOnly fallback={false} loadEditor={stub.load}
      onLinkClick={(href) => { opened.push(href); return false; }} />);
    for (const href of ["javascript:alert(1)", " JaVaScRiPt:alert(1)", "java\nscript:alert(1)", "\u0001javascript:alert(1)", "data:text/html,x", "vbscript:x", "file:///etc/passwd"]) {
      expect(click(renderedLink(href)).defaultPrevented).toBe(true);
    }
    expect(opened).toEqual([]);
    // With no host handler the same rule holds; safe links keep the browser's behavior.
    await render(<MarkdownEditor value="x" readOnly fallback={false} loadEditor={stubEditor().load} />);
    expect(click(renderedLink("javascript:alert(1)")).defaultPrevented).toBe(true);
    for (const href of ["https://example.com", "mailto:a@b.c", "docs/guide.md", "#usage", "?q=1"]) {
      expect(click(renderedLink(href)).defaultPrevented).toBe(false);
    }
  });

  test("a link the host declines keeps the browser's own behavior", async () => {
    const stub = stubEditor();
    await render(<MarkdownEditor value="x" readOnly fallback={false} loadEditor={stub.load} onLinkClick={() => false} />);
    expect(click(renderedLink("https://example.com")).defaultPrevented).toBe(false);
  });
});

describe("MarkdownEditor Tab order", () => {
  /** Dispatches a keydown on the editor's content, as ProseMirror would receive it, and says whether it got there. */
  const reachesContent = (init: KeyboardEventInit): boolean => {
    const content = host().firstElementChild!;
    let reached = false;
    const listener = () => {
      reached = true;
    };
    content.addEventListener("keydown", listener);
    content.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
    content.removeEventListener("keydown", listener);
    return reached;
  };

  test("declares that Tab leaves the editor by default", async () => {
    await render(<MarkdownEditor value="# hello" aria-label="World" />);
    // A ProseMirror body binds Tab to indentation, which makes the editor a
    // focus trap a keyboard user cannot leave. The default releases it.
    expect(host().getAttribute("data-escape-tab-order")).toBe("true");
  });

  test("a surface that wants the editor's own Tab can say so", async () => {
    await render(<MarkdownEditor value="# hello" aria-label="World" escapeTabOrder={false} />);
    expect(host().getAttribute("data-escape-tab-order")).toBe("false");
  });

  test("the rich editor never sees a plain Tab, and still sees every other key and chord", async () => {
    const stub = stubEditor();
    await render(<MarkdownEditor value="# hello" fallback={false} loadEditor={stub.load} />);
    expect(host().getAttribute("data-mode")).toBe("wysiwyg");
    expect(reachesContent({ key: "Tab" })).toBe(false);
    expect(reachesContent({ key: "Tab", shiftKey: true })).toBe(false);
    expect(reachesContent({ key: "a" })).toBe(true);
    expect(reachesContent({ key: "Tab", altKey: true })).toBe(true);
    expect(reachesContent({ key: "Tab", ctrlKey: true })).toBe(true);
    expect(reachesContent({ key: "Tab", metaKey: true })).toBe(true);
  });

  test("with escapeTabOrder={false} the rich editor takes Tab itself", async () => {
    const stub = stubEditor();
    await render(<MarkdownEditor value="# hello" fallback={false} loadEditor={stub.load} escapeTabOrder={false} />);
    expect(reachesContent({ key: "Tab" })).toBe(true);
  });
});

describe("MarkdownEditor reading the document", () => {
  test("getMarkdown answers the last document it saw when the editor throws during teardown", async () => {
    const stub = stubEditor();
    let torn = false;
    const Base = stub.module.Crepe;
    const module: MarkdownEditorModule = {
      ...stub.module,
      Crepe: class extends Base {
        override getMarkdown() {
          if (torn) throw new Error("editor view destroyed");
          return super.getMarkdown();
        }
      },
    };
    let handle: MarkdownEditorHandle | null = null;
    await render(
      <MarkdownEditor ref={(value) => { handle = value; }} value="seed" fallback={false} loadEditor={async () => module} />,
    );
    stub.typeInEditor("typed");
    expect(handle!.getMarkdown()).toBe("typed");
    torn = true;
    expect(handle!.getMarkdown()).toBe("typed");
  });

  test("a heading line inside a fenced code block is not a heading", async () => {
    const stub = stubEditor();
    const Base = stub.module.Crepe;
    // Renders an h1 for every `# ` line, fenced or not, so only the editor's own fence tracking picks the real one.
    const module: MarkdownEditorModule = {
      ...stub.module,
      Crepe: class extends Base {
        override async create() {
          for (const line of this.options.defaultValue.split("\n")) {
            if (!line.startsWith("# ")) continue;
            const heading = document.createElement("h1");
            heading.textContent = line.slice(2);
            this.options.root.append(heading);
          }
        }
      },
    };
    const seen: string[] = [];
    const original = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      seen.push(this.textContent ?? "");
    };
    try {
      let handle: MarkdownEditorHandle | null = null;
      await render(
        <MarkdownEditor
          ref={(value) => { handle = value; }}
          value={"# Real\n\n```sh\n# a comment\n```\n\ntext"}
          fallback={false}
          loadEditor={async () => module}
        />,
      );
      expect(handle!.scrollToLine(7)).toBe(true);
      expect(seen).toEqual(["Real"]);
    } finally {
      HTMLElement.prototype.scrollIntoView = original;
    }
  });
});
