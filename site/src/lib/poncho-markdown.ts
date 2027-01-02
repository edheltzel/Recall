import type { tableScroll } from "@cloudflare/nimbus-docs/markdown";
import { blockId, blockSeed, toneLabel, type Tone } from "../../design/patterns/document";

type Node = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
};

const alertTones: Record<string, Tone> = {
  NOTE: "note",
  IMPORTANT: "note",
  TIP: "tip",
  WARNING: "warn",
  CAUTION: "stop",
};

const el = (tagName: string, properties: Record<string, unknown>, children: Node[]): Node => ({
  type: "element",
  tagName,
  properties,
  children,
});
const text = (value: string): Node => ({ type: "text", value });
const textOf = (node: Node): string => node.value ?? (node.children ?? []).map(textOf).join("");
const find = (node: Node, tag: string): Node[] =>
  (node.children ?? []).flatMap((child) => (child.tagName === tag ? [child] : find(child, tag)));

/** Markdown tables become Poncho's labelled, scrollable table. */
export function ponchoTable(table: Node): Node {
  const id = blockId("table", textOf(table));
  const rows = find(table, "tr").map((row) => find(row, "td").map(textOf)[0]).filter(Boolean);
  const label = `Table: ${find(table, "th").map(textOf).join(", ")}. Rows: ${rows.slice(0, 4).join(", ")}`;
  return el(
    "div",
    { className: ["doc-table"], id, "data-block-id": id, "data-block": "table", role: "region", tabIndex: 0, ariaLabel: label },
    [el("table", { ...table.properties, className: ["table"] }, table.children ?? [])],
  );
}

/**
 * GitHub alerts (`> [!NOTE]`) and quotes that open with a bold lead
 * (`> **First run?** …`) become Poncho callouts. Other quotes stay quotes.
 */
export function ponchoCallout(quote: Node): Node | undefined {
  // Keep raw HTML nodes too; only the whitespace between blocks is dropped.
  const blocks = (quote.children ?? []).filter((child) => child.type !== "text" || child.value?.trim());
  const [first, ...rest] = blocks;
  if (first?.tagName !== "p") return undefined;
  const [lead, ...inline] = first.children ?? [];
  let tone: Tone = "note";
  let title: Node[] = [];
  let body: Node[];
  const alert = /^\s*\[!([A-Z]+)\]\s*/.exec(lead?.value ?? "");
  if (alert && alertTones[alert[1]]) {
    tone = alertTones[alert[1]];
    body = [text(lead.value!.slice(alert[0].length)), ...inline];
  } else if (lead?.tagName === "strong" && /[?:.!]\s*$/.test(textOf(lead))) {
    const plain = textOf(lead).trim() === `${toneLabel.note}:` && !find(lead, "a").length;
    title = plain ? [] : (lead.children ?? []);
    body = inline;
  } else if (lead?.tagName === "strong") {
    body = [lead, ...inline];
  } else {
    return undefined;
  }
  const id = blockId("callout", blockSeed(tone, textOf(quote)));
  const head = [el("span", { className: ["doc-callout__tone"] }, [text(toneLabel[tone])])];
  if (title.length) head.push(text(" "), el("span", { className: ["doc-callout__title"] }, title));
  const opening = body.some((node) => textOf(node).trim() || node.type !== "text") ? [el("p", {}, body)] : [];
  return el(
    "div",
    { className: ["doc-callout"], id, "data-block-id": id, "data-block": "callout", "data-tone": tone, role: "note" },
    [el("p", { className: ["doc-callout__head"] }, head), el("div", { className: ["doc-callout__body"] }, [...opening, ...rest])],
  );
}

/** Renders the docs' plain Markdown with Poncho's document components. */
export const ponchoMarkdown = {
  name: "recall:poncho",
  element: {
    filter: ["table", "blockquote", "input"],
    visit(node: Node) {
      if (node.properties?.className) return;
      if (node.tagName === "input") {
        return el("input", { ...node.properties, ariaLabel: node.properties?.checked ? "Done" : "To do" }, []);
      }
      return node.tagName === "table" ? ponchoTable(node) : ponchoCallout(node);
    },
  },
} as ReturnType<typeof tableScroll>;
