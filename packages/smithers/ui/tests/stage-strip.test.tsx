import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { StageStrip } from "../src/index";

test("stage outcomes can be read without relying on chip color", () => {
  const render = (status?: string) =>
    renderToStaticMarkup(<StageStrip stages={[{ label: <strong>Build</strong>, status }]} />);
  expect(render("failed")).toContain('<strong>Build</strong><span class="sui-sr-only">, failed</span>');
  expect(render(" done ")).toContain('<span class="sui-sr-only">, done</span>');
  expect(render()).not.toContain("sui-sr-only");
  expect(render("  ")).not.toContain("sui-sr-only");
});
