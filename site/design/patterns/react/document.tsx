import type { ReactNode } from "react";
import {
  blockSeed, chartModel, chipGlyph, chipLabel, codeLines, diffLines, isChipCell, isIsoDate, resolveId, statusLabel, toneLabel, toneStatus, treeSeed, trendArrow, trendLabel,
  type CalloutProps, type TableCell, type ChartProps, type EventProps, type TimelineProps, type CodeProps, type DiffProps, type DocProps, type FigureProps, type FileTreeProps,
  type StatProps, type StatsProps, type StatusChipProps, type StepProps, type StepsProps, type TableProps, type TabProps, type TabsProps, type TreeEntry,
} from "../document";

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "poncho-tabs": { class?: string; id?: string; "data-block-id"?: string; "data-block"?: string; "data-label"?: string; children?: ReactNode };
    }
  }
}

type Kids = { children?: ReactNode };

export function Doc({ id, children }: DocProps & Kids) {
  return <article className="doc" id={id}>{children}</article>;
}

export function Callout({ tone = "note", title, id, children }: CalloutProps & Kids) {
  const bid = resolveId("callout", id, blockSeed(tone, title));
  return (
    <div className="doc-callout" id={bid} data-block-id={bid} data-block="callout" data-tone={tone} role="note">
      <p className="doc-callout__head"><span className="doc-callout__tone">{toneLabel[tone]}</span>{title ? <span className="doc-callout__title">{title}</span> : null}</p>
      <div className="doc-callout__body">{children}</div>
    </div>
  );
}

export function Figure({ caption, number, id, children }: FigureProps & Kids) {
  const bid = resolveId("figure", id, caption);
  return (
    <figure className="doc-figure" id={bid} data-block-id={bid} data-block="figure" style={number ? { counterSet: `figure ${number}` } : undefined}>
      <div className="doc-figure__body">{children}</div>
      <figcaption><span className="doc-figure__n">{number ? `Figure ${number}` : null}</span>{caption}</figcaption>
    </figure>
  );
}

export function StatusChip({ tone, label }: StatusChipProps) {
  const text = chipLabel({ tone, label });
  return (
    <span className="doc-chip" data-tone={tone}>
      <svg className="doc-chip__glyph" viewBox="0 0 14 14" aria-hidden="true" focusable="false"><path d={chipGlyph[tone]} /></svg>
      {text}
    </span>
  );
}

function CellContent({ cell }: { cell: TableCell }) {
  return isChipCell(cell) ? <StatusChip {...cell.chip} /> : <>{cell}</>;
}

export function Table({ columns, rows, caption, rowHeaders = false, align, id }: TableProps) {
  const bid = resolveId("table", id, caption ?? columns.join("|"));
  const cls = (j: number) => (align?.[j] && align[j] !== "left" ? `is-${align[j]}` : undefined);
  return (
    <div className="doc-table" id={bid} data-block-id={bid} data-block="table" role="region" tabIndex={0} aria-label={caption ?? `Table: ${columns.join(", ")}`}>
      <table className="table">
        {caption ? <caption>{caption}</caption> : null}
        <thead><tr>{columns.map((c, j) => <th key={j} scope="col" className={cls(j)}>{c}</th>)}</tr></thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>{row.map((cell, j) => (rowHeaders && j === 0 ? <th key={j} scope="row" className={cls(j)}><CellContent cell={cell} /></th> : <td key={j} className={cls(j)}><CellContent cell={cell} /></td>))}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CodeHead({ file, lang }: { file?: string; lang?: string }) {
  if (!file && !lang) return null;
  return <figcaption className="doc-code__head"><span className="doc-code__file">{file ?? ""}</span><span className="doc-code__lang">{lang ?? ""}</span></figcaption>;
}

export function Code({ code, lang, file, highlight = [], id }: CodeProps) {
  const bid = resolveId("code", id, `${file ?? ""}|${code}`);
  const marks = new Set(highlight);
  return (
    <figure className="doc-code" id={bid} data-block-id={bid} data-block="code">
      <CodeHead file={file} lang={lang} />
      <pre className="doc-code__pre" tabIndex={0}><code>{codeLines(code).map((line, i) => (marks.has(i + 1) ? <mark key={i} className="doc-code__line">{`${line}\n`}</mark> : <span key={i} className="doc-code__line">{`${line}\n`}</span>))}</code></pre>
    </figure>
  );
}

export function Diff({ patch, file, id }: DiffProps) {
  const bid = resolveId("diff", id, `${file ?? ""}|${patch}`);
  return (
    <figure className="doc-code doc-diff" id={bid} data-block-id={bid} data-block="diff">
      <CodeHead file={file} lang="diff" />
      <pre className="doc-code__pre" tabIndex={0}><code>{diffLines(patch).map((line, i) => (line.kind === "add" ? <ins key={i} className="doc-code__line" data-kind="add">{`${line.text}\n`}</ins> : line.kind === "del" ? <del key={i} className="doc-code__line" data-kind="del">{`${line.text}\n`}</del> : <span key={i} className="doc-code__line" data-kind={line.kind}>{`${line.text}\n`}</span>))}</code></pre>
    </figure>
  );
}

export function Tabs({ label, id, children }: TabsProps & Kids) {
  const bid = resolveId("tabs", id, label);
  return (
    <poncho-tabs class="doc-tabs" id={bid} data-block-id={bid} data-block="tabs" data-label={label}>
      <p className="doc-tabs__label">{label}</p>
      {children}
    </poncho-tabs>
  );
}

export function Tab({ label, id, children }: TabProps & Kids) {
  const bid = resolveId("tab", id, label);
  return (
    <section className="doc-tab" id={bid} data-block-id={bid} data-block="tab" aria-labelledby={`${bid}-label`}>
      <p className="doc-tab__label" id={`${bid}-label`}>{label}</p>
      <div className="doc-tab__body">{children}</div>
    </section>
  );
}

export function Steps({ label, id, children }: StepsProps & Kids) {
  const bid = resolveId("steps", id, label);
  return <ol className="doc-steps" id={bid} data-block-id={bid} data-block="steps" aria-label={label}>{children}</ol>;
}

export function Step({ title, status, id, children }: StepProps & Kids) {
  const bid = resolveId("step", id, title);
  return (
    <li className="doc-step" id={bid} data-block-id={bid} data-block="step" data-status={status}>
      <p className="doc-step__title"><span className="doc-step__name">{title}</span>{status ? <span className="doc-step__status">{statusLabel[status]}</span> : null}</p>
      <div className="doc-step__body">{children}</div>
    </li>
  );
}

function TreeList({ entries }: { entries: TreeEntry[] }) {
  return (
    <ul className="doc-tree__list">
      {entries.map((entry, i) => (
        <li key={i}>
          <span className="doc-tree__name" data-kind={entry.children ? "dir" : "file"}>{entry.name}</span>
          {entry.note ? <span className="doc-tree__note">{entry.note}</span> : null}
          {entry.children?.length ? <TreeList entries={entry.children} /> : null}
        </li>
      ))}
    </ul>
  );
}

export function FileTree({ entries, label, id }: FileTreeProps) {
  const bid = resolveId("tree", id, `${label}|${treeSeed(entries)}`);
  return (
    <div className="doc-tree" id={bid} data-block-id={bid} data-block="tree" role="group" aria-label={label}>
      <TreeList entries={entries} />
    </div>
  );
}

export function Stats({ label, id, children }: StatsProps & Kids) {
  const bid = resolveId("stats", id, label);
  return (
    <div className="doc-stats" id={bid} data-block-id={bid} data-block="stats" role="group" aria-label={label}>
      <dl className="doc-stats__list">{children}</dl>
    </div>
  );
}

export function Stat({ label, value, delta, tone, status, trend }: StatProps) {
  return (
    <div className="doc-stat" data-tone={tone}>
      <dt>{label}</dt>
      <dd className="doc-stat__value">{value}</dd>
      {tone ? <dd className="doc-stat__status"><StatusChip tone={tone} label={status ?? toneStatus[tone]} /></dd> : null}
      {trend ? (
        <dd className="doc-stat__delta"><span className="doc-stat__trend" aria-hidden="true">{trendArrow[trend]}</span> {trendLabel[trend]}{delta ? `, ${delta}` : ""}</dd>
      ) : delta ? <dd className="doc-stat__delta">{delta}</dd> : null}
    </div>
  );
}

export function Chart(props: ChartProps) {
  const m = chartModel(props);
  const { kind, title, summary, number } = props;
  return (
    <figure className="doc-figure doc-chart" id={m.bid} data-block-id={m.bid} data-block="chart" data-kind={kind} style={number ? { counterSet: `figure ${number}` } : undefined}>
      <div className="doc-figure__body">
        {m.key.length ? (
          <ul className="doc-chart__key">
            {m.key.map((k) => (
              <li key={k.series}>
                <svg className="doc-chart__swatch" viewBox="0 0 28 12" aria-hidden="true" focusable="false">
                  {kind === "bar"
                    ? <path className="doc-chart__bar" data-series={k.series} data-fill={k.style.bar} fill={k.paint} d={k.bar} />
                    : <><path className="doc-chart__line" data-series={k.series} data-style={k.style.line} d={k.line} /><path className="doc-chart__marker" data-series={k.series} data-shape={k.style.shape} d={k.marker} /></>}
                </svg>
                <span className="doc-chart__keytext">{`${k.label} (${k.words})`}</span>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="doc-chart__plot" role="group" tabIndex={0} aria-label={`${title}, chart`}>
          <svg viewBox={`0 0 ${m.width} ${m.height}`} width={m.wide ? m.width : undefined} height={m.wide ? m.height : undefined} data-wide={m.wide ? "true" : undefined} role="img" aria-labelledby={`${m.titleId} ${m.descId}`}>
            <title id={m.titleId}>{title}</title>
            <desc id={m.descId}>{summary}</desc>
            {m.patterns.length ? (
              <defs>
                {m.patterns.map((p) => (
                  <pattern key={p.id} id={p.id} width="6" height="6" patternUnits="userSpaceOnUse">
                    {p.kind === "hatch" ? <path className="doc-chart__hatch" d="M0 6L6 0" /> : <path className="doc-chart__hatch" d="M2 3h2" />}
                  </pattern>
                ))}
              </defs>
            ) : null}
            {m.grid.map((g, i) => <line key={`g${i}`} className="doc-chart__grid" x1={g.x1} y1={g.y1} x2={g.x2} y2={g.y2} />)}
            {m.ticks.map((t, i) => <text key={`t${i}`} className="doc-chart__tick" x={t.x} y={t.y} textAnchor={t.anchor}>{t.text}</text>)}
            {m.bars.map((b, i) => <path key={`b${i}`} className="doc-chart__bar" data-series={b.series} data-fill={b.fill} fill={b.paint} d={b.d} />)}
            <line className="doc-chart__zero" x1={m.zero.x1} y1={m.zero.y1} x2={m.zero.x2} y2={m.zero.y2} />
            {m.lines.map((l) => <path key={`l${l.series}`} className="doc-chart__line" data-series={l.series} data-style={l.style} d={l.d} />)}
            {m.markers.map((p, i) => <path key={`p${i}`} className="doc-chart__marker" data-series={p.series} data-shape={p.shape} data-y={p.y} d={p.d} />)}
            {m.labels.map((l, i) => <text key={`c${i}`} className="doc-chart__label" x={l.x} y={l.y} textAnchor={l.anchor}>{l.text}</text>)}
            {m.values.map((v, i) => <text key={`v${i}`} className="doc-chart__value" x={v.x} y={v.y} textAnchor={v.anchor}>{v.text}</text>)}
          </svg>
        </div>
      </div>
      <figcaption><span className="doc-figure__n">{number ? `Figure ${number}` : null}</span>{title}</figcaption>
      <details className="doc-chart__data"><summary>Show the data as a table</summary><Table {...m.table} /></details>
    </figure>
  );
}

export function Timeline({ label, id, children }: TimelineProps & Kids) {
  const bid = resolveId("timeline", id, label);
  return <ol className="doc-timeline" id={bid} data-block-id={bid} data-block="timeline" aria-label={label}>{children}</ol>;
}

export function Event({ date, title, status, id, children }: EventProps & Kids) {
  const bid = resolveId("event", id, blockSeed(date, title));
  return (
    <li className="doc-event" id={bid} data-block-id={bid} data-block="event" data-status={status}>
      <p className="doc-event__head">
        {isIsoDate(date) ? <time className="doc-event__date" dateTime={date}>{date}</time> : <span className="doc-event__date">{date}</span>}
        <span className="doc-event__title">{title}</span>
        {status ? <span className="doc-event__status">{statusLabel[status]}</span> : null}
      </p>
      <div className="doc-event__body">{children}</div>
    </li>
  );
}
