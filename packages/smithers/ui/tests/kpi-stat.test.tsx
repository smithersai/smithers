import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { KpiStat } from "../src/index";

test("KpiStat keeps a zero hint and omits empty hints", () => {
  const metric = (hint?: number | boolean | string | null) =>
    renderToStaticMarkup(<KpiStat label="Runs" value={7} hint={hint} />);
  expect(metric(0)).toContain('<div class="sui-kpi-hint">0</div>');
  for (const empty of [undefined, null, false, ""]) expect(metric(empty)).not.toContain("sui-kpi-hint");
});
