import { flag, idList, type Flags, type SectionArgument } from "./cli-arguments.js";
import type { CommandDefinition } from "./cli-command.js";
import type { FileSystem } from "./fs.js";
import { readFrontmatter } from "./frontmatter.js";
import { listRecords, type RecordEntry, type RecordType } from "./records.js";
import { knowledgeTypes, recordTypes } from "./record-types.js";
import { isCalendarDate, matchesRecord, recordBody, searchPassages, searchRecords, storyById, walkDependencies } from "./record-query.js";
import { recordSections, recordSummary } from "./record-content.js";
import { taskBlockers } from "./task.js";
import { expandStoryId } from "./story-id.js";

type RecordGroup = "knowledge" | "work";

const recordFields = ["id", "title", "type", "status", "file", "body", "summary"] as const;
const metadataFields = [
  "parent", "priority", "related", "source", "supersedes", "depends_on", "blocked_by", "blocked", "blocked_reason", "deferred_reason", "created_at", "accepted_at",
];
const filterFlags = [
  "type", "status", "parent", "related-to", "source", "supersedes",
  "created-since", "created-before", "accepted-since", "accepted-before", "fields", "limit",
];
const workFilters = ["priority", "depends-on", "dependencies-of", "transitive"];
const booleanFlags = ["json", "body", "transitive"];

function filterHelp(group: RecordGroup): string {
  return [
    ...(group === "knowledge" ? [
      `Record types for lists and search: --type ${knowledgeTypes.join("|")}.`,
      "Use research for evidence and findings, brainstorm for ideas, and adr for architectural decisions.",
    ] : [
      "--priority 1..5 matches story priority (default 3).",
      "--depends-on STORY-ID finds stories that depend on this story (numeric IDs accepted).",
      "--dependencies-of STORY-ID finds stories this story depends on (numeric IDs accepted).",
      "--transitive includes indirect links. Both directions include depends_on and blocked_by.",
    ]),
    "Filters combine with AND: --status STATUS, --parent ID, --related-to ID, --source ID, --supersedes ID.",
    "Relationship filters match the IDs recorded in frontmatter.",
    "--created-since, --accepted-since include the date (YYYY-MM-DD).",
    "--created-before, --accepted-before exclude the date. Undated records are skipped.",
    "--fields takes comma-separated names: " + [...recordFields, ...metadataFields].join(", ") + ".",
  ].join("\n");
}

const bodyHelp = "--body returns the Markdown body without YAML frontmatter.";

function listExample(group: RecordGroup): string {
  return group === "work" ? "agentctl work list --dependencies-of STORY-0001 --fields id,title,summary"
    : "agentctl knowledge list --type note --source STORY-0001";
}

function searchExample(group: RecordGroup): string {
  return group === "work" ? 'agentctl work search "verification gate" --parent PRD-0001'
    : 'agentctl knowledge search "task claims" --type adr --status accepted';
}

export function recordLookupDetails(group: RecordGroup): string {
  return [
    filterHelp(group),
    "Use --fields id,title,summary for bounded discovery before reading full bodies.",
    "Search supports /pattern/flags, --ids ID[,ID...], --group-by none|id and the query-specific excerpt field.",
    "Use an explicit --limit to bound discovery or matching passages; without it all matches are returned.",
    "List/search JSON always contains results; total and hasMore appear only when a limit applies.",
    "Show accepts one or more IDs; JSON is keyed by canonical record ID.",
    bodyHelp,
    "",
    "Examples",
    `  ${searchExample(group)}`,
    `  ${listExample(group)}`,
    `  agentctl ${group} show ${group === "work" ? "1 2" : "ADR-0001 PRD-0001"} --fields title,status --json`,
  ].join("\n");
}

function validateFlags(flags: Flags, allowed: readonly string[]): void {
  for (const [name, value] of Object.entries(flags)) {
    if (name !== "json" && !allowed.includes(name)) throw new Error(`Unknown option: --${name}`);
    if (booleanFlags.includes(name)) {
      if (value !== true) throw new Error(`--${name} does not take a value.`);
    } else if (typeof value !== "string" || !value.trim()) {
      throw new Error(`--${name} requires a value.`);
    }
  }
}

function integerOption(flags: Flags, name: string, max = Number.MAX_SAFE_INTEGER): number | undefined {
  const value = flag(flags, name);
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!/^\d+$/.test(value) || number < 1 || number > max) {
    throw new Error(max === Number.MAX_SAFE_INTEGER ? `--${name} requires a positive integer.` : `--${name} requires an integer from 1 to ${max}.`);
  }
  return number;
}

function dateOption(flags: Flags, name: string): string | undefined {
  const value = flag(flags, name);
  if (value !== undefined && !isCalendarDate(value)) throw new Error(`--${name} requires a valid YYYY-MM-DD date.`);
  return value;
}

function listType(command: RecordGroup, value?: string): RecordType | undefined {
  if (command === "work") {
    if (value && value !== "story") throw new Error("Use --type story with work commands.");
    return "story";
  }
  if (!value) return undefined;
  const type = knowledgeTypes.find((type) => type === value);
  if (!type) throw new Error(`Use --type ${knowledgeTypes.join("|")} with knowledge commands.`);
  return type;
}

function selectedFields(value: string | undefined, searching: boolean, grouping?: "none" | "id"): string[] | undefined {
  if (!value) return undefined;
  const fields = [...new Set(value.split(",").map((field) => field.trim()))];
  const allowed = grouping ? [...recordFields.filter((field) => field !== "body"), ...metadataFields,
    ...(grouping === "none" ? ["line", "match"] : ["matches"])]
    : [...recordFields, ...metadataFields, ...(searching ? ["excerpt"] : [])];
  const invalid = fields.findIndex((field) => !allowed.includes(field));
  if (invalid >= 0) throw new Error(`Unknown result field: ${fields[invalid] || "(empty)"}`);
  return fields;
}

function projectFields(record: RecordEntry, fields: readonly string[], excerpt?: string): Record<string, unknown> {
  const values = { id: record.id, title: record.title, status: record.status, type: record.type, file: record.file, excerpt };
  return Object.fromEntries(fields.map((field) => {
    if (field === "body") return [field, recordBody(record)];
    if (field === "summary") return [field, recordSummary(record)];
    const value = Object.hasOwn(values, field) ? values[field as keyof typeof values] : record.metadata[field];
    return [field, value ?? null];
  }));
}

function renderFields(row: Record<string, unknown>): string {
  const { body, ...columns } = row;
  const line = Object.values(columns).map((value) => {
    const text = Array.isArray(value) ? value.join(",") : String(value ?? "");
    return text || "-";
  }).join("\t");
  return [line, typeof body === "string" ? body.trimEnd() || "-" : ""].filter(Boolean).join("\n");
}

function envelope<T>(results: T[], total: number, limit: number | undefined) {
  return limit === undefined ? { results } : { results, total, hasMore: total > limit };
}

/** Read the source offset from the same body snapshot, rather than counting normalized body lines. */
function originalBodyLine(fs: FileSystem, record: RecordEntry): number {
  const raw = fs.readFileSync(record.file, "utf8");
  const front = readFrontmatter(raw);
  if (!front || front.body !== record.body) throw new Error(`Record changed during search: ${record.id}. Retry the search.`);
  return raw.slice(0, front.bodyStart).split("\n").length;
}

function readPassages(
  fs: FileSystem, records: RecordEntry[], query: string, grouping: "none" | "id",
  fields: string[] | undefined, limit: number | undefined, json: boolean,
): unknown {
  const matches = searchPassages(records, query, (record) => originalBodyLine(fs, record));
  const selected = matches.slice(0, limit);
  const project = (record: RecordEntry, keys: string[], extra: Record<string, unknown>) =>
    Object.fromEntries(keys.map((key) => [key, Object.hasOwn(extra, key) ? extra[key] : projectFields(record, [key])[key]]));
  let rows: Record<string, unknown>[];
  if (grouping === "none") {
    rows = selected.map(({ record, line, match }) => project(record, fields ?? ["id", "line", "match"], { line, match }));
  } else {
    const groups = new Map<string, { record: RecordEntry; matches: { line: number; match: string }[] }>();
    for (const { record, line, match } of selected) {
      const existing = groups.get(record.id);
      if (existing) existing.matches.push({ line, match });
      else groups.set(record.id, { record, matches: [{ line, match }] });
    }
    rows = [...groups.values()].map(({ record, matches }) => project(record, fields ?? ["id", "matches"], { matches }));
  }
  if (json) return envelope(rows, matches.length, limit);
  const lines = rows.map(({ matches, ...row }) => {
    const heading = Object.keys(row).length ? renderFields(row) : "";
    const passages = Array.isArray(matches) ? matches.map(({ line, match }) => `  ${line}: ${match}`) : [];
    return [heading, ...passages].filter(Boolean).join("\n");
  });
  if (selected.length < matches.length) lines.push(`Showing ${selected.length} of ${matches.length} matches. Increase --limit for more.`);
  return lines.join("\n") || "No matches.";
}

function readList(
  fs: FileSystem, root: string, command: RecordGroup, action: "list" | "search", args: string[], flags: Flags, usage: string,
): unknown {
  const searching = action === "search";
  if (args.length !== (searching ? 1 : 0)) throw new Error(`Usage: ${usage}`);
  const allowed = [...filterFlags, ...(command === "work" ? workFilters : []), ...(searching ? ["ids", "group-by"] : [])];
  validateFlags(flags, allowed);
  const group = flag(flags, "group-by");
  if (group !== undefined && group !== "none" && group !== "id") throw new Error("--group-by requires none or id.");
  const type = listType(command, flag(flags, "type"));
  const fields = selectedFields(flag(flags, "fields"), searching, group);
  const limit = integerOption(flags, "limit");
  const requested = idList(flags, "ids");
  const filters = {
    status: flag(flags, "status"),
    parent: flag(flags, "parent"),
    priority: integerOption(flags, "priority", 5),
    relatedTo: flag(flags, "related-to"),
    source: flag(flags, "source"),
    supersedes: flag(flags, "supersedes"),
    createdSince: dateOption(flags, "created-since"),
    createdBefore: dateOption(flags, "created-before"),
    acceptedSince: dateOption(flags, "accepted-since"),
    acceptedBefore: dateOption(flags, "accepted-before"),
  };
  const dependency = flag(flags, "depends-on");
  const dependent = flag(flags, "dependencies-of");
  if (dependency && dependent) throw new Error("Use either --depends-on or --dependencies-of.");
  const anchor = expandStoryId(dependency ?? dependent);
  if (flags.transitive && !anchor) throw new Error("--transitive requires --depends-on or --dependencies-of.");

  // Validate explicit IDs against the entire index before applying any filters.
  // Dependency traversal still sees all stories, even if only a few IDs were requested.
  const all = requested ? listRecords(fs, root) : undefined;
  const ids = requested ? new Set(resolveShowRecords(fs, root, command, requested, all).map(({ id }) => id)) : undefined;
  const records = all ? all.filter((record) => type ? record.type === type : record.type !== "story")
    : type ? listRecords(fs, root, type)
      : knowledgeTypes.flatMap((kind) => listRecords(fs, root, kind)).sort((left, right) => left.id.localeCompare(right.id));
  const linked = anchor && walkDependencies(records, anchor, dependency ? "dependents" : "dependencies", flags.transitive === true);
  const filtered = records.filter((record) => (!ids || ids.has(record.id)) && (!linked || linked.has(record.id)) && matchesRecord(record, filters));
  if (group) return readPassages(fs, filtered, args[0], group, fields, limit, flags.json === true);
  const matches = searching ? searchRecords(filtered, args[0]) : filtered.map((record) => ({ record, excerpt: "" }));
  const results = matches.slice(0, limit);
  const hasMore = results.length < matches.length;
  const defaultFields = searching ? ["id", "title", "type", "status", "excerpt"]
    : command === "knowledge" ? ["id", "title", "type", "status"] : ["id", "title", "status", "parent"];
  if (flags.json) {
    const rows = results.map(({ record, excerpt }) => {
      const row = projectFields(record, fields ?? defaultFields, excerpt);
      if (!fields && command === "work" && !searching && record.metadata.parent === undefined) delete row.parent;
      return row;
    });
    return envelope(rows, matches.length, limit);
  }

  const lines = results.map(({ record, excerpt }) => {
    if (fields) return renderFields(projectFields(record, fields, excerpt));
    const prefix = `${record.id}: `;
    const title = searching && record.title.startsWith(prefix) ? record.title.slice(prefix.length) : record.title;
    const heading = `${record.id} [${record.status}] ${title}`;
    return excerpt ? `${heading}\n  ${excerpt}` : heading;
  });
  if (hasMore) lines.push(`Showing ${results.length} of ${matches.length} matches. Increase --limit for more.`);
  const empty = searching ? "No matches." : command === "knowledge" ? "No knowledge records." : "No stories.";
  return lines.join(fields?.includes("body") ? "\n\n" : "\n") || empty;
}

/** Collect all requested records from one index, validating the entire batch before output. */
function resolveShowRecords(fs: FileSystem, root: string, group: RecordGroup, args: string[], all?: RecordEntry[]): RecordEntry[] {
  const ids = [...new Set(args.map((id) => group === "work" ? expandStoryId(id) : id))];
  const prefixes = Object.values(recordTypes).map(({ prefix }) => prefix);
  for (const id of ids) {
    if (!prefixes.some((prefix) => new RegExp(`^${prefix}-\\d{4,}$`).test(id))) {
      throw new Error(`Invalid record ID: '${id}'. Expected a canonical record ID${group === "work" ? " or numeric story ID" : ""}.`);
    }
  }
  const index = new Map<string, RecordEntry[]>();
  for (const record of all ?? listRecords(fs, root)) {
    const matches = index.get(record.id);
    if (matches) matches.push(record);
    else index.set(record.id, [record]);
  }
  return ids.map((id) => {
    const matches = index.get(id) ?? [];
    if (!matches.length) throw new Error(`Unknown record: ${id}`);
    if (matches.length > 1) throw new Error(`Multiple records use the ID ${id}.`);
    const record = matches[0];
    if (group === "work" && record.type !== "story") throw new Error(`Not a story: ${id}`);
    if (group === "knowledge" && record.type === "story") throw new Error(`Not a knowledge record: ${id}`);
    if (!id.startsWith(recordTypes[record.type].prefix + "-")) {
      throw new Error(`Record ID and type disagree: ${id}`);
    }
    return record;
  });
}

/** Canonical fields win; retain conflicting custom frontmatter in a reserved escape hatch. */
function fullRecord(record: RecordEntry): Record<string, unknown> {
  const canonical = { type: record.type, title: record.title, status: record.status, file: record.file, body: recordBody(record) };
  const reserved = new Set(["id", "frontmatter", ...Object.keys(canonical)]);
  const metadata: [string, unknown][] = [];
  const conflicts: [string, unknown][] = [];
  for (const [key, value] of Object.entries(record.metadata)) {
    if (key === "id" && value === record.id) continue;
    if (Object.hasOwn(canonical, key) && value === canonical[key as keyof typeof canonical]) continue;
    (reserved.has(key) ? conflicts : metadata).push([key, value]);
  }
  return {
    ...Object.fromEntries(metadata), ...canonical,
    ...(conflicts.length ? { frontmatter: Object.fromEntries(conflicts) } : {}),
  };
}

function readShow(
  fs: FileSystem, root: string, group: RecordGroup, args: string[], flags: Flags, sections: SectionArgument[], usage: string,
): unknown {
  if (!args.length) throw new Error(`Usage: ${usage}`);
  validateFlags(flags, ["body", "fields"]);
  const fields = selectedFields(flag(flags, "fields"), false);
  const names = [...new Set(sections.flatMap(({ flag, value }) => {
    if (flag !== "section" || !value) throw new Error("Use --section NAME[,NAME...] for retrieval.");
    const keys = value.split(",").map((name) => name.trim());
    if (keys.some((name) => !/^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u.test(name) || name !== name.toLowerCase())) {
      throw new Error("Use lowercase section names such as outcome,acceptance-criteria.");
    }
    return keys;
  }))];
  if (Number(Boolean(flags.body)) + Number(Boolean(fields)) + Number(Boolean(names.length)) > 1) {
    throw new Error("Use only one of --body, --fields or --section.");
  }
  const records = resolveShowRecords(fs, root, group, args);
  if (names.length) {
    const rows = records.map((record) => [record.id, recordSections(record, names)] as const);
    if (flags.json) return Object.fromEntries(rows);
    return rows.map(([id, values]) => `<!-- ${id} -->\n` + Object.entries(values)
      .map(([name, value]) => `## ${name}\n\n${value ?? "(section not found)"}`).join("\n\n")).join("\n\n---\n\n");
  }
  if (flags.json) {
    return Object.fromEntries(records.map((record) => [
      record.id, fields ? projectFields(record, fields) : flags.body ? recordBody(record) : fullRecord(record),
    ]));
  }
  const rendered = records.map((record) => fields ? renderFields(projectFields(record, fields))
    : flags.body ? recordBody(record) : fs.readFileSync(record.file, "utf8"));
  if (rendered.length === 1) return rendered[0];
  // Keep an explicit ID even when a projection does not select it.
  return rendered.map((value, index) => `<!-- ${records[index].id} -->\n${value}`).join("\n\n---\n\n");
}

export function recordLookupCommands(group: RecordGroup): CommandDefinition[] {
  return [
    {
      name: "list",
      summary: "List records matching the supplied filters.",
      syntax: "[filters] [--fields LIST] [--limit N] [--json]",
      details: `${filterHelp(group)}\nJSON contains { results }; limited lists also include total and hasMore.\n\nExample: ${listExample(group)}`,
      run({ fs, root, args, flags, emit, usage }) {
        emit(readList(fs, root, group, "list", args, flags, usage));
        return 0;
      },
    },
    {
      name: "search",
      summary: "Search record IDs, titles, and bodies.",
      syntax: "TEXT [filters] [--ids LIST] [--group-by none|id] [--fields LIST] [--limit N] [--json]",
      details: [
        filterHelp(group),
        "Plain text requires all words, case-insensitively. Use '/token|usage/i' for a native regex with flags; slash-leading queries require /pattern/flags.",
        "Default discovery ranks records and provides excerpt. --ids LIST scopes the search to validated record IDs.",
        "--group-by none returns body passages as { id, line, match }; --group-by id groups them as { id, matches: [{ line, match }] }.",
        "Passage mode requires all literal words on the same line; regex scans the whole body and returns one passage per starting line. Lines include frontmatter.",
        "Passage fields: record metadata (except body), plus line,match for none or matches for id. Passages are bounded to 240 characters.",
        "No implicit limit. --limit N caps records or passages before grouping; JSON contains total and hasMore only with an explicit limit.",
        "Regex evaluation has a 2-second batch execution budget; use scoped IDs and explicit limits for investigation.",
        "",
        `Example: ${searchExample(group)}`,
      ].join("\n"),
      run({ fs, root, args, flags, emit, usage }) {
        emit(readList(fs, root, group, "search", args, flags, usage));
        return 0;
      },
    },
    {
      name: "show",
      summary: "Read one or more records by stable ID.",
      syntax: "ID [ID ...] [--body | --fields LIST | --section LIST] [--json]",
      acceptsSections: true,
      details: [
        bodyHelp,
        "--fields selects comma-separated names: " + [...recordFields, ...metadataFields].join(", ") + ".",
        "Use only one of --body, --fields or --section. JSON is keyed by canonical record ID, even for one record.",
        "--section NAME[,NAME...] reads only selected level-two Markdown sections by lowercase slug; absent sections are null.",
        "Use --fields summary for a bounded authored summary or deterministic extract (up to 400 characters).",
        "Field projections always return objects; absent fields are null.",
        group === "work" ? "Accepts canonical or numeric story IDs." : "Accepts canonical knowledge record IDs.",
      ].join("\n"),
      run({ fs, root, args, flags, sections, emit, usage }) {
        emit(readShow(fs, root, group, args, flags, sections, usage));
        return 0;
      },
    },
  ];
}

export const workBlockersCommand: CommandDefinition = {
  name: "blockers",
  summary: "Inspect blockers for selected stories or the entire pending/ready queue.",
  syntax: "[ID ...] [--json]",
  details: [
    "Supply one or more story IDs, either canonical (STORY-0054) or numeric (54).",
    "Without IDs, report only pending/ready stories with blockers. Explicit IDs include stories with no blockers.",
    "JSON is a map of canonical story IDs to arrays of reasons; an empty array means no per-story blockers.",
    "Uses task claim's blocker rules, not its lifecycle or single-active-task checks.",
    "Example: agentctl work blockers 54 55 STORY-0056 --json",
  ].join("\n"),
  run({ fs, root, args, flags, emit }) {
    validateFlags(flags, []);
    const ids = [...new Set(args.map((id) => {
      const canonical = expandStoryId(id);
      if (/^STORY-\d{4,}$/.test(canonical)) return canonical;
      throw new Error(`Invalid story ID: '${id}'. Expected a numeric ID or STORY-0001.`);
    }))];
    const records = listRecords(fs, root);
    const all = new Map(records.map((record) => [record.id, record]));
    const stories = new Map<string, RecordEntry[]>();
    for (const record of records) {
      if (record.type !== "story") continue;
      const matches = stories.get(record.id);
      if (matches) matches.push(record);
      else stories.set(record.id, [record]);
    }
    const selected = ids.length ? ids : [...stories.keys()].filter((id) =>
      stories.get(id)!.some((story) => story.status === "pending" || story.status === "ready"));
    const results: [string, string[]][] = [];
    for (const id of selected) {
      const task = storyById(stories.get(id) ?? [], id);
      const reasons = taskBlockers(task, all);
      if (ids.length || reasons.length) results.push([id, reasons]);
    }
    emit(flags.json ? Object.fromEntries(results)
      : results.map(([id, reasons]) => reasons.length ? `${id}: ${reasons.join("; ")}` : `No blockers for ${id}.`).join("\n")
        || "No blocked pending/ready stories.");
    return 0;
  },
};
