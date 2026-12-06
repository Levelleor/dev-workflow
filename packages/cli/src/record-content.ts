import { toString } from "mdast-util-to-string";
import { parseMarkdown } from "./markdown.js";
import type { RecordEntry } from "./records.js";
import type { RecordType } from "./record-types.js";

export const summaryMaxLength = 400;
const preferredSection: Record<RecordType, string> = {
  story: "outcome", prd: "problem", adr: "decision", note: "discovery",
  research: "question", brainstorm: "problem",
};

function compact(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

export function validSummary(value: unknown): value is string {
  return typeof value === "string" && compact(value).length > 0
    && Array.from(compact(value)).length <= summaryMaxLength;
}

function bounded(text: string): string {
  const chars = Array.from(compact(text));
  return chars.length <= summaryMaxLength ? chars.join("")
    : chars.slice(0, summaryMaxLength - 1).join("").trimEnd() + "…";
}

function sectionKey(heading: string): string {
  return heading.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
}

function sectionsOf(body: string) {
  const nodes = parseMarkdown(body).children;
  const sections: { key: string; content: string }[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.type !== "heading" || node.depth !== 2) continue;
    const boundary = nodes.slice(i + 1).find((next) => next.type === "heading" && next.depth <= 2);
    sections.push({
      key: sectionKey(toString(node, { includeHtml: false })),
      content: body.slice(node.position!.end.offset!, boundary?.position?.start.offset ?? body.length)
        .replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, ""),
    });
  }
  return sections;
}

/** Exact Markdown section content; preserve nested headings and fenced code. */
export function recordSections(record: RecordEntry, names: readonly string[]): Record<string, string | null> {
  const sections = sectionsOf(record.body);
  return Object.fromEntries(names.map((name) => {
    const matches = sections.filter((section) => section.key === name);
    if (matches.length > 1) throw new Error(`Ambiguous section '${name}' in ${record.id}.`);
    return [name, matches[0]?.content ?? null];
  }));
}

function meaningfulText(body: string): string {
  const node = parseMarkdown(body).children.find((node) =>
    (node.type === "paragraph" || node.type === "list" || node.type === "blockquote")
    && compact(toString(node, { includeHtml: false })));
  if (!node) return "";
  // Separate block/list items without adding spaces inside inline Markdown formatting.
  return compact(node.type === "list" || node.type === "blockquote"
    ? node.children.map((child) => toString(child, { includeHtml: false })).join(" ")
    : toString(node, { includeHtml: false }));
}

/** An authored summary or deterministic extract; never substitute a search hit or call a model. */
export function recordSummary(record: RecordEntry): string | null {
  const authored = record.metadata.summary;
  if (typeof authored === "string" && compact(authored)) return bounded(authored);
  const preferred = sectionsOf(record.body).find((section) => section.key === preferredSection[record.type]);
  const text = (preferred && meaningfulText(preferred.content)) || meaningfulText(record.body);
  return text ? bounded(text) : null;
}
