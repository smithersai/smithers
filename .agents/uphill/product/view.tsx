/** @jsxImportSource react */
import { readFileSync } from "node:fs"
import { renderToStaticMarkup } from "react-dom/server"
import { UphillGauge, uphillCss, uphillScoreBand } from "@smthrs/ui"
import { ArrowDownToLine, ArrowRight, ChevronDown, CircleHelp, GitCommitHorizontal, CalendarDays,
  GitCompareArrows, ExternalLink, X, Check, Cpu, FlaskConical } from "lucide-react"
import type { Report } from "./report.ts"

export interface Artifact {
  version: number
  run: string
  commit: string
  updatedAt: string
  environment: string
  workload: string
  busy: boolean
  report: Report
}

const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8")
const repo = "https://github.com/smithersai/smithers"
const fixed = (n: number) => String(Number(n.toFixed(n < 1 ? 3 : 2)))
function format(value: number, unit: string, target?: number) {
  const scale = unit !== "ns" ? 1 : value >= 1e9 ? 1e9 : 1e6
  const suffix = unit === "ns" ? (scale === 1e9 ? " s" : " ms")
    : unit === "%" ? "%" : unit === "transactions/step" ? " tx/step" : " " + unit
  const n = value / scale
  const rounded = fixed(n)
  return (target !== undefined && value !== target && rounded === fixed(target / scale) ? String(n) : rounded) + suffix
}

function WarmRuns({ metric }: { metric: Report["categories"][number]["metrics"][number] }) {
  const { samples, unit, target } = metric
  if (!samples.length) return null
  const scale = Math.max(...samples, target)
  return <div className="runs">
    <h3>Warm runs <span>Target {format(target, unit)}</span></h3>
    {samples.map((value, index) => <div key={index}>
      <span>Run {index + 1}</span>
      <span className="track" aria-hidden="true">
        <span style={{ width: 100 * value / scale + "%" }}/>
        <span className="tick" style={{ left: 100 * target / scale + "%" }}/>
      </span>
      <span>{format(value, unit, target)}</span>
    </div>)}
  </div>
}

function Page({ data }: { data: Artifact }) {
  const { report, commit, updatedAt, environment } = data
  const { categories, opportunities } = report
  const rows = categories.flatMap(c => c.metrics.map(m => ({
    c, m, gap: opportunities.find(o => o.category === c.name && o.metric === m.name)
  }))).sort((a, b) => (b.gap?.gain ?? 0) - (a.gap?.gain ?? 0))
  const exportUrl = "data:application/json;charset=utf-8," + encodeURIComponent(JSON.stringify(data, null, 2))
  return <>
    <header><div className="wrap bar">
      <div className="brand">
        <img alt="" width="30" height="30" src={"data:image/svg+xml," + encodeURIComponent(file("../../../apps/mvp/scripts/factory/web/mark.svg"))}/>
        Smithers <span>/</span> <span>Uphill</span>
      </div>
      <button id="help" aria-haspopup="dialog"><CircleHelp aria-hidden="true"/> Scoring</button>
    </div></header>
    <main className="wrap">
      <div className="heading">
        <h1>Product health</h1>
        <div className="controls">
          <button id="compare"><GitCompareArrows aria-hidden="true"/> Compare</button>
          <input hidden id="upload" type="file" accept=".json,application/json"/>
          <a className="primary" download={"smithers-" + commit.slice(0, 8) + ".json"} href={exportUrl}>
            <ArrowDownToLine aria-hidden="true"/> Export JSON
          </a>
        </div>
        <div className="meta">
          <a href={repo + "/commit/" + commit}><GitCommitHorizontal aria-hidden="true"/>{commit.slice(0, 8)}</a>
          <span><CalendarDays aria-hidden="true"/>{new Date(updatedAt).toLocaleString("en-US", {
            month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC"
          })} UTC</span>
          <span><Cpu aria-hidden="true"/>{environment}</span>
        </div>
      </div>
      {data.busy && <p className="busy">High host load · Recheck execution and journal timings on an idle machine.</p>}
      <div id="message" role="status"></div>
      <section aria-label="Category scores" className="panel">
        <div className="gauges">
          {categories.map(c => <button className="gauge" key={c.name} data-category={c.name} aria-pressed="false">
            <UphillGauge score={c.score} label={c.title} size="lg"/>
            <strong>{c.title}</strong><small>{c.subject}</small>
          </button>)}
        </div>
        <div className="legend">
          <span><i data-band="poor"/>0–49</span>
          <span><i data-band="warn"/>50–89</span>
          <span><i data-band="good"/>90–100</span>
        </div>
      </section>
      <section aria-label="Measurements" className="measurements">
        <div className="tools">
          <h2 id="selection">Metrics</h2>
          <button hidden id="reset">Clear filter <X aria-hidden="true"/></button>
          <div className="switch">
            <button id="gaps" aria-pressed={opportunities.length > 0}>Opportunities <span>{opportunities.length}</span></button>
            <button id="regressions" hidden aria-pressed="false">Regressions <span>0</span></button>
            <button id="all" aria-pressed={opportunities.length === 0}>All metrics <span>{rows.length}</span></button>
          </div>
        </div>
        <div className="panel table">
          <div className="grid labels" aria-hidden="true"><span>Metric</span><span>Measured</span><span>Target</span><span>Score</span><span>Potential gain</span></div>
          {rows.map(({ c, m, gap }) => {
            const band = uphillScoreBand(m.score)
            return <details key={m.name} data-group={c.name} data-key={m.name} data-gap={Boolean(gap)}
              hidden={opportunities.length > 0 && !gap}>
              <summary className="grid">
                <div className="name"><i data-band={band}/><div><b>{m.title}</b><small>{c.title}{m.variable && <span className="spread">High spread</span>}</small></div></div>
                <div className="actual">
                  <span className="sr-only">Measured </span>
                  {m.value === m.target && m.score < 100 && (m.better === "higher" ? "<" : ">")}
                  {format(m.value, m.unit, m.target)}
                  <small className="delta"/>
                </div>
                <div className="target"><span className="targetLabel">Target </span>{format(m.target, m.unit)}</div>
                <div className="score" data-band={band}>
                  <span className="sr-only">Score </span><div><div style={{width: m.score + "%"}}/></div>{m.score}
                </div>
                <div className="gain">{gap
                  ? <><span className="sr-only">Potential gain in {c.title} </span>+{fixed(gap.gain)} pts</>
                  : <><Check aria-hidden="true"/>Met</>}</div>
                <ChevronDown aria-hidden="true"/>
              </summary>
              <div className="more">
                <div><h3>Measurement</h3><p>{m.description}</p>
                  <WarmRuns metric={m}/>
                  <a href={repo + "/blob/" + commit + "/" + c.source}>Method <ExternalLink aria-hidden="true"/></a>
                </div>
                <div><h3>{gap ? <><ArrowRight aria-hidden="true"/> Potential gain · +{fixed(gap.gain)} in {c.title}</> : <><Check aria-hidden="true"/> Target met</>}</h3>
                  <p>{m.note}</p>
                  {m.variable && <p className="caution">The slowest run took over 1.5× the fastest. Recheck before optimizing.</p>}
                  <p className="comparison" hidden/>
                </div>
              </div>
            </details>
          })}
          <p id="empty" aria-live="polite" hidden>All targets met in this view.</p>
        </div>
      </section>
    </main>
    <dialog aria-labelledby="about">
      <div className="bar"><h2 id="about">How scoring works</h2><button aria-label="Close" id="close"><X aria-hidden="true"/></button></div>
      <p>Lower is better for time and SQL counts. Divide the target by the measured value. For pass rates, divide the measured value by the target. Multiply by 100 and round to the nearest point. Only metrics that meet their target earn 100. A miss earns at most 99, even if the displayed value rounds to the target.</p>
      <p>Each gauge averages its metric scores. Potential gain is the number of category points one metric could add by reaching its target, before rounding. The largest gains appear first.</p>
      <p>In the warm runs chart, the vertical line marks the target. Each row uses the same scale within that chart. Write transactions are shown as tx/step.</p>
      <h3><FlaskConical aria-hidden="true"/> Lab benchmarks</h3>
      <p>Execution and journal timings use the median of three warm runs with fresh SQLite files. Each p95 uses nearest rank within a run. High spread means the slowest run exceeded 1.5 times the fastest. The 5 ms, 75 SQL, 5 transaction, 0.5 ms and 10 ms budgets are proposed engineering goals.</p>
      <p>CI replays 565 held-out changes from 18 repositories. The timing sample covers 90 changes with new failures across 17 repositories. The CI score tracks restored and warm runners against the December 25 warm median. The empty runner is a comparison only. The scheduler was tuned on this corpus. Agent checks use scripted replies and an in-memory engine.</p>
      <p>Compare uses a previous JSON export from matching hardware and workloads. Gauge changes are in points. The table shows relative changes or percentage points for rates. Choose Regressions to see metrics that got worse even if they still meet their target. Choose All metrics to check changes flagged as uncertain due to high spread or host load.</p>
    </dialog>
  </>
}

export function render(data: Artifact) {
  const body = renderToStaticMarkup(<Page data={data}/>)
  return '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Product health · Smithers</title><style>' + uphillCss + file("product.css") +
    "</style></head><body>" + body + "<script>" + file("interactions.js") + "</script></body></html>"
}
