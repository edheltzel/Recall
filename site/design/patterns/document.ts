export type Tone = "note" | "tip" | "warn" | "stop";
export type StepStatus = "done" | "current" | "todo";
export type Align = "left" | "center" | "right";
export type ChipTone = "ok" | "warn" | "info" | "stop" | "neutral";
export type Trend = "up" | "down" | "flat";
export type StatusChipProps = { tone: ChipTone; label: string };
export type Cell = string | number;
export type TableCell = Cell | { chip: StatusChipProps };
export type TreeEntry = { name: string; note?: string; children?: TreeEntry[] };

export type DocProps = { id?: string };
export type CalloutProps = { tone?: Tone; title?: string; id?: string };
export type FigureProps = { caption: string; number?: number; id?: string };
export type TableProps = { columns: string[]; rows: TableCell[][]; caption?: string; rowHeaders?: boolean; align?: Align[]; id?: string };
export type CodeProps = { code: string; lang?: string; file?: string; highlight?: number[]; id?: string };
export type DiffProps = { patch: string; file?: string; id?: string };
export type TabsProps = { label: string; id?: string };
export type TabProps = { label: string; id?: string };
export type StepsProps = { label: string; id?: string };
export type StepProps = { title: string; status?: StepStatus; id?: string };
export type FileTreeProps = { entries: TreeEntry[]; label: string; id?: string };
export type StatsProps = { label: string; id?: string };
export type ChartKind = "bar" | "line";
export type ChartSeries = { key: string; label: string };
export type ChartRow = Record<string, string | number>;
export type ChartProps = { kind: ChartKind; title: string; summary: string; x: string; xLabel?: string; series: ChartSeries[]; data: ChartRow[]; prefix?: string; suffix?: string; decimals?: number; number?: number; id?: string };
export type TimelineProps = { label: string; id?: string };
export type EventProps = { date: string; title: string; status?: StepStatus; id?: string };
export type StatProps = { label: string; value: Cell; delta?: string; tone?: ChipTone; status?: string; trend?: Trend };

export type DiffLine = { kind: "add" | "del" | "hunk" | "meta" | "same"; text: string };

export const toneLabel: Record<Tone, string> = { note: "Note", tip: "Tip", warn: "Warning", stop: "Stop" };
export const statusLabel: Record<StepStatus, string> = { done: "Done", current: "Now", todo: "Next" };
export const trendLabel: Record<Trend, string> = { up: "Up", down: "Down", flat: "Flat" };
export const trendArrow: Record<Trend, string> = { up: "\u2191", down: "\u2193", flat: "\u2192" };

export const chipGlyph: Record<ChipTone, string> = {
  ok: "M2.5 7.5l3 3 6-7",
  warn: "M7 1.5l6 11H1zM7 5.5v3.5M7 10.5v1",
  info: "M7 1.4a5.6 5.6 0 1 0 0 11.2a5.6 5.6 0 1 0 0-11.2zM7 6v4.5M7 3.8v1",
  stop: "M1.5 1.5h11v11h-11zM4.5 4.5l5 5M9.5 4.5l-5 5",
  neutral: "M7 1.4a5.6 5.6 0 1 0 0 11.2a5.6 5.6 0 1 0 0-11.2z",
};

export const toneStatus: Record<ChipTone, string> = { ok: "OK", warn: "Warning", info: "Info", stop: "Problem", neutral: "No status" };

export function hasVisibleText(value: string | undefined): boolean {
  return !!value && value.replace(/[\s\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Z}]/gu, "").length > 0;
}

export function chipLabel({ label }: StatusChipProps): string {
  const text = label.trim();
  if (!hasVisibleText(text)) throw new Error("StatusChip needs a label. Colour is never the only signal, so the status must be printed.");
  return text;
}

export function isChipCell(cell: TableCell): cell is { chip: StatusChipProps } {
  return typeof cell === "object" && cell !== null && "chip" in cell;
}

export function blockId(kind: string, seed: string): string {
  let h = 0x811c9dc5;
  const s = `${kind}\u0000${seed}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${kind}-${(h >>> 0).toString(36)}`;
}

export function resolveId(kind: string, id: string | undefined, seed: string): string {
  return id ?? blockId(kind, seed);
}

export function codeLines(code: string): string[] {
  return code.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
}

export function diffLines(patch: string): DiffLine[] {
  let oldLeft = 0;
  let newLeft = 0;
  return codeLines(patch).map((text): DiffLine => {
    if (text.startsWith("\\")) return { kind: "meta", text };
    if (oldLeft > 0 || newLeft > 0) {
      if (text.startsWith("+")) { newLeft--; return { kind: "add", text }; }
      if (text.startsWith("-")) { oldLeft--; return { kind: "del", text }; }
      oldLeft--;
      newLeft--;
      return { kind: "same", text };
    }
    const hunk = text.match(/^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/);
    if (hunk) {
      oldLeft = Number(hunk[1] ?? 1);
      newLeft = Number(hunk[2] ?? 1);
      return { kind: "hunk", text };
    }
    if (text.startsWith("@@")) return { kind: "hunk", text };
    if (/^(diff |index |--- |\+\+\+ )/.test(text)) return { kind: "meta", text };
    if (text.startsWith("+")) return { kind: "add", text };
    if (text.startsWith("-")) return { kind: "del", text };
    return { kind: "same", text };
  });
}

export function blockSeed(...parts: (string | number | undefined)[]): string {
  return parts.map((part) => String(part ?? "").replace(/\s+/g, " ").trim()).join("|");
}

export function duplicateBlockIds(html: string): string[] {
  const counts = new Map<string, number>();
  for (const m of html.matchAll(/\sdata-block-id="([^"]+)"/g)) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
  return [...counts].filter(([, n]) => n > 1).map(([id]) => id);
}

export function assertUniqueBlockIds(html: string): void {
  const dupes = duplicateBlockIds(html);
  if (dupes.length) throw new Error(`Duplicate data-block-id: ${dupes.join(", ")}. Add an explicit id to each of these blocks.`);
}

export function treeSeed(entries: TreeEntry[]): string {
  return entries.map((e) => (e.children ? `${e.name}/(${treeSeed(e.children)})` : e.name)).join(",");
}

export function isIsoDate(value: string): boolean {
  const m = value.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/);
  if (!m) return false;
  const [year, month] = [Number(m[1]), Number(m[2])];
  if (month < 1 || month > 12) return false;
  if (m[3] === undefined) return true;
  const day = Number(m[3]);
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return day >= 1 && day <= days;
}

type Pt = { x: string; y: string; anchor: "start" | "middle" | "end"; text: string };
type Seg = { x1: string; y1: string; x2: string; y2: string };
export type ChartStyle = { line: string; lineWords: string; shape: string; shapeWords: string; bar: string; barWords: string };
export type ChartModel = {
  bid: string; titleId: string; descId: string; width: number; height: number; wide: boolean;
  grid: Seg[]; zero: Seg; ticks: Pt[]; labels: Pt[]; values: Pt[];
  bars: { d: string; series: number; fill: string; paint?: string }[];
  lines: { d: string; series: number; style: string }[];
  markers: { d: string; series: number; shape: string; y: string }[];
  key: { label: string; words: string; series: number; style: ChartStyle; line: string; marker: string; bar: string; paint?: string }[];
  patterns: { id: string; kind: "hatch" | "dots" }[];
  table: TableProps;
};

export const chartStyles: ChartStyle[] = [
  { line: "solid", lineWords: "solid line", shape: "round", shapeWords: "round markers", bar: "solid", barWords: "solid bars" },
  { line: "dashed", lineWords: "dashed line", shape: "square", shapeWords: "square markers", bar: "outline", barWords: "outlined bars" },
  { line: "dotted", lineWords: "dotted line", shape: "triangle", shapeWords: "triangle markers", bar: "hatch", barWords: "hatched bars" },
  { line: "dashdot", lineWords: "dash-dot line", shape: "diamond", shapeWords: "diamond markers", bar: "dots", barWords: "dotted bars" },
];

const n1 = (v: number): string => {
  const s = (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, "");
  return s === "-0" ? "0" : s;
};

function group(digits: string): string {
  const [int, frac] = digits.split(".");
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (frac ? `.${frac}` : "");
}

export function formatChartValue(v: number, { prefix = "", suffix = "", decimals }: Pick<ChartProps, "prefix" | "suffix" | "decimals">): string {
  const abs = Math.abs(v);
  const body = decimals === undefined ? String(abs) : abs.toFixed(decimals);
  const sign = v < 0 && Number(body) !== 0 ? "-" : "";
  return `${sign}${prefix}${body.includes("e") ? body : group(body)}${suffix}`;
}

const charWidth = (c: string): number => {
  const code = c.codePointAt(0) ?? 0;
  if (code >= 0x1100 && (code <= 0x115f || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe30 && code <= 0xfe4f) || (code >= 0xff00 && code <= 0xff60) || (code >= 0xffe0 && code <= 0xffe6) || code >= 0x1f000)) return 1.1;
  if (code > 0x7e) return 0.8;
  if (/[WMm@]/.test(c)) return 0.95;
  if (/[w]/.test(c)) return 0.8;
  if (/[A-Z]/.test(c)) return 0.72;
  if (/[0-9]/.test(c)) return 0.6;
  if (/[iljtfI.,:;'|!() ]/.test(c)) return 0.34;
  if (/[a-z]/.test(c)) return 0.58;
  return 0.66;
};

const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("en", { granularity: "grapheme" }) : undefined;

export function graphemes(text: string): string[] {
  return segmenter ? [...segmenter.segment(text)].map((g) => g.segment) : Array.from(text);
}

const graphemeWidth = (g: string): number => {
  const base = g.normalize("NFC");
  if (/\p{Extended_Pictographic}/u.test(base)) return 1.35;
  return charWidth([...base][0] ?? " ");
};

export function textWidth(text: string, size: number, mono = false): number {
  const parts = graphemes(text);
  return Math.ceil(size * (mono ? parts.length * 0.64 : parts.reduce((w, g) => w + graphemeWidth(g), 0)));
}

function fitText(text: string, max: number, size: number): string {
  if (textWidth(text, size) <= max) return text;
  const parts = graphemes(text);
  while (parts.length > 1 && textWidth(`${parts.join("").trimEnd()}\u2026`, size) > max) parts.pop();
  return `${parts.join("").trimEnd()}\u2026`;
}

function fitNames(names: string[], max: number, size: number): string[] {
  let common = 0;
  if (names.length > 1) {
    while (names.every((n) => n[common] !== undefined && n[common] === names[0][common])) common++;
    common = common > 0 ? names[0].lastIndexOf(" ", common - 1) + 1 : 0;
  }
  const out = names.map((n) => {
    if (textWidth(n, size) <= max) return n;
    const own = n.slice(common);
    if (!common || !own) return fitText(n, max, size);
    const tail = fitText(own, Math.max(max * 0.6, max - textWidth(n.slice(0, common), size)), size);
    return `${fitText(n.slice(0, common).trimEnd(), Math.max(24, max - textWidth(tail, size) - 4), size).replace(/\u2026?$/, "\u2026")} ${tail}`;
  });
  const seen = out.map((n) => n.replace(/\s+/g, " ").trim());
  const unique = (list: string[]) => new Set(list).size === list.length;
  if (unique(seen)) return seen;
  const suffixed = seen.map((n, j) => (seen.indexOf(n) === seen.lastIndexOf(n) ? n : `${n} (${j + 1})`));
  return unique(suffixed) ? suffixed : seen.map((n, j) => `${j + 1}. ${n}`);
}

function niceStep(span: number): number {
  const raw = span / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = raw / mag;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag;
}

function scaleFor(values: number[]) {
  let lo = Math.min(0, ...values);
  let hi = Math.max(0, ...values);
  if (lo === hi) hi = 1;
  const step = niceStep(hi - lo);
  lo = Math.floor(lo / step + 1e-9) * step;
  hi = Math.ceil(hi / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let t = lo; t <= hi + step / 2; t += step) ticks.push(Math.round(t / step) * step);
  return { lo, hi, ticks };
}

function markerPath(shape: string, x: number, y: number): string {
  const r = 4;
  if (shape === "square") return `M${n1(x - r)} ${n1(y - r)}h${2 * r}v${2 * r}h${-2 * r}Z`;
  if (shape === "triangle") return `M${n1(x)} ${n1(y - r - 1)}L${n1(x + r + 1)} ${n1(y + r)}H${n1(x - r - 1)}Z`;
  if (shape === "diamond") return `M${n1(x)} ${n1(y - r - 1)}L${n1(x + r + 1)} ${n1(y)}L${n1(x)} ${n1(y + r + 1)}L${n1(x - r - 1)} ${n1(y)}Z`;
  return `M${n1(x - r)} ${n1(y)}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
}

export function chartModel(props: ChartProps): ChartModel {
  const { kind, title, summary, x, xLabel, series, data, id } = props;
  if (!hasVisibleText(title)) throw new Error("Chart needs a title with visible text.");
  if (!hasVisibleText(summary)) throw new Error("Chart needs a summary: one or two sentences that say what it shows, for screen readers.");
  if (!data?.length) throw new Error("Chart needs at least one row of data.");
  series?.forEach((s, j) => { if (!hasVisibleText(s.label)) throw new Error(`Chart series ${j + 1} needs a label with visible text.`); });
  if (!series?.length || series.length > 4) throw new Error(`Chart takes at most 4 series and at least 1; got ${series?.length ?? 0}.`);
  if (props.decimals !== undefined && !(Number.isInteger(props.decimals) && props.decimals >= 0 && props.decimals <= 20)) throw new Error(`Chart decimals must be a whole number from 0 to 20; got ${props.decimals}.`);
  data.forEach((row, i) => {
    if (row[x] === undefined || row[x] === "") throw new Error(`Chart row ${i + 1}: "${x}" is missing.`);
    for (const s of series) {
      const v = row[s.key];
      if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`Chart row ${i + 1}: "${s.key}" must be a number, got ${JSON.stringify(v)}.`);
      if (v !== 0 && (Math.abs(v) > 1e15 || Math.abs(v) < 1e-15)) throw new Error(`Chart row ${i + 1}: "${s.key}" is ${v}, outside the supported range (sizes from 1e-15 to 1e15). Scale the data and name the unit in suffix, for example " M".`);
    }
  });
  const bid = resolveId("chart", id, blockSeed(kind, title));
  const paint = (j: number) => { const f = chartStyles[j].bar; return f === "hatch" || f === "dots" ? `url(#${bid}-${f})` : undefined; };
  const fmt = (v: number) => formatChartValue(v, props);
  const values = data.flatMap((row) => series.map((s) => row[s.key] as number));
  const sc = scaleFor(values);
  const tickText = (t: number) => formatChartValue(Number(t.toPrecision(12)), { ...props, decimals: undefined });
  const width = 640;
  const m: ChartModel = {
    bid, titleId: `${bid}-title`, descId: `${bid}-desc`, width, height: 0, wide: false,
    grid: [], zero: { x1: "0", y1: "0", x2: "0", y2: "0" }, ticks: [], labels: [], values: [],
    bars: [], lines: [], markers: [], key: [], patterns: [],
    table: {
      id: `${bid}-data`, caption: `${title}: data`, rowHeaders: true,
      columns: [xLabel ?? x, ...series.map((s) => s.label)],
      align: ["left", ...series.map(() => "right" as const)],
      rows: data.map((row) => [String(row[x]), ...series.map((s) => fmt(row[s.key] as number))]),
    },
  };
  if (kind === "bar") {
    const top = 8, barH = 18, gap = 14;
    const labels = data.map((row) => fitText(String(row[x]), 260, 12.5));
    const valueTexts = data.flatMap((row) => series.map((s) => fmt(row[s.key] as number)));
    const tickTexts = sc.ticks.map(tickText);
    const left = Math.max(Math.max(...labels.map((l) => textWidth(l, 12.5))) + 18, textWidth(tickTexts[0], 11, true) / 2 + 6);
    const right = Math.max(Math.max(...valueTexts.map((v) => textWidth(v, 11.5, true))) + 14, textWidth(tickTexts[tickTexts.length - 1], 11, true) / 2 + 6);
    const tickNeed = Math.max(...tickTexts.map((t) => textWidth(t, 11, true))) + 10;
    const last = sc.ticks.length - 1;
    const must = [...new Set([0, sc.ticks.indexOf(0), last].filter((k) => k >= 0))].sort((a, b) => a - b);
    const mustGap = Math.min(...must.slice(1).map((k, n) => k - must[n]));
    const minPlot = Number.isFinite(mustGap) && last > 0 ? (tickNeed * last) / mustGap : 0;
    m.width = Math.max(width, Math.ceil(left + right + Math.max(200, minPlot)));
    const band = series.length * barH + gap;
    const plotH = data.length * band;
    m.height = top + plotH + 30;
    const X = (v: number) => left + ((v - sc.lo) / (sc.hi - sc.lo)) * (m.width - left - right);
    const zx = X(0);
    const spacing = last > 0 ? (m.width - left - right) / last : Infinity;
    const minGap = Math.max(1, Math.ceil(tickNeed / spacing - 1e-9));
    const stepUnits = last > 0 ? sc.ticks[1] - sc.ticks[0] : 1;
    const labelled: number[] = [];
    for (const k of [...must, ...sc.ticks.map((_, k) => k).filter((k) => Math.round(sc.ticks[k] / stepUnits) % minGap === 0)]) {
      if (labelled.every((l) => Math.abs(l - k) >= minGap)) labelled.push(k);
    }
    sc.ticks.forEach((t, k) => {
      m.grid.push({ x1: n1(X(t)), y1: n1(top), x2: n1(X(t)), y2: n1(top + plotH) });
      if (labelled.includes(k)) m.ticks.push({ x: n1(X(t)), y: n1(m.height - 8), anchor: "middle", text: tickTexts[k] });
    });
    m.zero = { x1: n1(zx), y1: n1(top), x2: n1(zx), y2: n1(top + plotH) };
    data.forEach((row, i) => {
      const y0 = top + i * band + gap / 2;
      m.labels.push({ x: n1(left - 10), y: n1(y0 + (series.length * barH) / 2 + 4), anchor: "end", text: labels[i] });
      series.forEach((s, j) => {
        const v = row[s.key] as number;
        const a = X(Math.min(0, v)), b = X(Math.max(0, v)), y = y0 + j * barH;
        m.bars.push({ d: `M${n1(a)} ${n1(y + 2)}H${n1(b)}V${n1(y + barH - 2)}H${n1(a)}Z`, series: j, fill: chartStyles[j].bar, paint: paint(j) });
        m.values.push({ x: n1(v < 0 ? zx + 6 : b + 6), y: n1(y + barH / 2 + 4), anchor: "start", text: fmt(v) });
      });
    });
    series.forEach((_, j) => { const f = chartStyles[j].bar; if (f === "hatch" || f === "dots") m.patterns.push({ id: `${bid}-${f}`, kind: f }); });
  } else {
    const top = 24, bottom = 40, right = 24;
    m.height = 280;
    const plotH = m.height - top - bottom;
    const tickTexts = sc.ticks.map(tickText);
    const left = Math.max(...tickTexts.map((t) => textWidth(t, 11, true))) + 14;
    const labels = data.map((row) => fitText(String(row[x]), 140, 12.5));
    const valueWidth = (i: number) => (series.length === 1 ? textWidth(fmt(data[i][series[0].key] as number), 11.5, true) : 0);
    const slot = Math.max(...data.map((_, i) => Math.max(textWidth(labels[i], 12.5), valueWidth(i)))) + 12;
    const every = data.length > 1 ? Math.max(1, Math.ceil((slot * (data.length - 1)) / 3200)) : 1;
    const last = data.length - 1;
    const shown = (i: number) => i === last || (i % every === 0 && last - i >= every);
    const firstValue = valueWidth(0);
    const innerL = Math.max(16, Math.max(textWidth(labels[0], 12.5), firstValue) / 2 - left + 6);
    const innerR = Math.max(16, Math.max(textWidth(labels[labels.length - 1], 12.5), valueWidth(data.length - 1)) / 2 - right + 6);
    if (data.length > 1) m.width = Math.max(width, Math.ceil(left + innerL + innerR + right + ((data.length - 1) * slot) / every));
    const Y = (v: number) => top + ((sc.hi - v) / (sc.hi - sc.lo)) * plotH;
    const X = (i: number) => (data.length === 1 ? (left + m.width - right) / 2 : left + innerL + (i * (m.width - left - right - innerL - innerR)) / (data.length - 1));
    sc.ticks.forEach((t, i) => {
      m.grid.push({ x1: n1(left), y1: n1(Y(t)), x2: n1(m.width - right), y2: n1(Y(t)) });
      m.ticks.push({ x: n1(left - 8), y: n1(Y(t) + 4), anchor: "end", text: tickTexts[i] });
    });
    m.zero = { x1: n1(left), y1: n1(Y(0)), x2: n1(m.width - right), y2: n1(Y(0)) };
    const ends: { x: number; want: number; text: string }[] = [];
    const endNames = fitNames(series.map((s) => s.label), 160, 11.5);
    data.forEach((_, i) => { if (shown(i)) m.labels.push({ x: n1(X(i)), y: n1(m.height - 14), anchor: "middle", text: labels[i] }); });
    series.forEach((s, j) => {
      const st = chartStyles[j];
      const pts = data.map((row, i) => [X(i), Y(row[s.key] as number)] as const);
      if (pts.length > 1) m.lines.push({ d: pts.map(([px, py], i) => `${i ? "L" : "M"}${n1(px)} ${n1(py)}`).join(""), series: j, style: st.line });
      pts.forEach(([px, py]) => m.markers.push({ d: markerPath(st.shape, px, py), series: j, shape: st.shape, y: n1(py) }));
      if (series.length === 1) {
        for (const i of data.map((_, k) => k).filter(shown)) m.values.push({ x: n1(pts[i][0]), y: n1(pts[i][1] - 10), anchor: "middle", text: fmt(data[i][s.key] as number) });
      } else {
        const [px, py] = pts[pts.length - 1];
        ends.push({ x: data.length > 1 ? px - 8 : px - 10, want: py + 4, text: `${endNames[j]} ${fmt(data[data.length - 1][s.key] as number)}` });
      }
    });
    if (ends.length) {
      const lineH = 15, minY = 14, maxY = m.height - bottom + 4;
      const placed = ends.map((e, k) => ({ ...e, k })).sort((a, b) => a.want - b.want || a.k - b.k);
      placed.forEach((e, k) => { e.want = Math.max(e.want, k ? placed[k - 1].want + lineH : minY); });
      const over = placed[placed.length - 1].want - maxY;
      if (over > 0) placed.forEach((e) => { e.want = Math.max(minY, e.want - over); });
      for (const e of placed.sort((a, b) => a.k - b.k)) m.values.push({ x: n1(e.x), y: n1(e.want), anchor: "end", text: e.text });
    }
  }
  m.wide = m.width > width;
  if (series.length > 1) {
    m.key = series.map((s, j) => {
      const st = chartStyles[j];
      return { label: s.label, words: kind === "bar" ? st.barWords : `${st.lineWords}, ${st.shapeWords}`, series: j, style: st, line: "M0 6H28", marker: markerPath(st.shape, 14, 6), bar: "M4 1H24V11H4Z", paint: kind === "bar" ? paint(j) : undefined };
    });
  }
  return m;
}
