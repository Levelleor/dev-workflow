import { runInNewContext } from "node:vm";

export type RegexQuery = { pattern: string; flags: string };
export type RegexSpan = { index: number; length: number };
type RegexInput = { id: string; title: string; body: string };
type RegexHit = { id?: RegexSpan; title?: RegexSpan; body: RegexSpan[] };

export function parseRegexQuery(query: string): RegexQuery | undefined {
  if (!query.startsWith("/")) return undefined;
  let end = query.length - 1;
  for (; end > 0; end--) {
    if (query[end] !== "/") continue;
    let escapes = 0;
    for (let i = end - 1; i >= 0 && query[i] === "\\"; i--) escapes++;
    if (escapes % 2 === 0) break;
  }
  if (end === 0) throw new Error("Invalid regular expression: expected /pattern/flags.");
  const pattern = query.slice(1, end);
  const flags = query.slice(end + 1);
  // Compile only, without executing a potentially expensive expression on the main thread.
  try {
    new RegExp(pattern, flags);
  } catch (error) {
    throw new Error(`Invalid regular expression: ${error instanceof Error ? error.message : String(error)}`);
  }
  return { pattern, flags };
}

const regexTimeoutMs = 2_000;

// Only this fixed program is evaluated; the pattern, flags and documents are data.
// The VM timeout interrupts synchronous native RegExp execution, including backtracking.
// One deadline covers the entire batch, not each record or each match.
const program = String.raw`
(() => {
  const regex = new RegExp(pattern, flags);
  const scanner = new RegExp(pattern, regex.global || regex.sticky ? flags : flags + "g");
  const unicode = scanner.unicode || scanner.unicodeSets;
  const first = (text) => {
    regex.lastIndex = 0;
    const hit = regex.exec(text);
    return hit ? { index: hit.index, length: hit[0].length } : undefined;
  };
  const passages = (body) => {
    const hits = [];
    if (!body) return hits;
    scanner.lastIndex = 0;
    let nextLine = body.indexOf("\n");
    let lineStart = 0;
    let lastLine = -1;
    for (let hit; (hit = scanner.exec(body)) !== null;) {
      const index = hit.index;
      const length = hit[0].length;
      if (index === body.length && body.endsWith("\n")) break;
      while (nextLine !== -1 && nextLine < index) {
        lineStart = nextLine + 1;
        nextLine = body.indexOf("\n", lineStart);
      }
      if (lineStart !== lastLine) {
        hits.push({ index, length });
        lastLine = lineStart;
      }
      if (length === 0) {
        const point = body.codePointAt(scanner.lastIndex);
        scanner.lastIndex += unicode && point !== undefined && point > 0xffff ? 2 : 1;
      }
    }
    return hits;
  };
  return inputs.map(({ id, title, body }) => {
    if (grouped) return { body: passages(body) };
    const hit = first(body);
    return { id: first(id), title: first(title), body: hit ? [hit] : [] };
  });
})()
`;

export function regexHits(query: RegexQuery, inputs: RegexInput[], grouped: boolean): RegexHit[] {
  try {
    return runInNewContext(program, { ...query, inputs, grouped }, { timeout: regexTimeoutMs }) as RegexHit[];
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ERR_SCRIPT_EXECUTION_TIMEOUT") {
      throw new Error("Regular expression search exceeded its 2-second execution budget. Narrow the scope or simplify the pattern.");
    }
    throw error;
  }
}
