/** @jsxImportSource react */
import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { CollaboratorCarets } from "../../src/collaborators";
import { Textarea } from "../../src/input";

const value = "hello world ".repeat(6);
const collaborators = [
  { id: "a", name: "Ada", anchor: 0, head: 0 },
  { id: "b", name: "Ben", anchor: 60, head: 60 },
];

function SharedField({ code }: { code: boolean }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [visible, setVisible] = useState(true);
  return (
    <section id={code ? "code" : "wrapped"}>
      <div className="sui-collaborative-field">
        <Textarea ref={field} code={code} readOnly value={value} style={{ width: 400, height: 240, font: "16px/20px monospace" }} />
        {visible && <CollaboratorCarets field={field} value={value} collaborators={collaborators} />}
      </div>
      <button onClick={() => setVisible(false)}>Hide carets</button>
    </section>
  );
}

createRoot(document.getElementById("app")!).render(
  <>
    <SharedField code={false} />
    <SharedField code />
  </>,
);
