import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { runCli } from "../src/cli.js";
import type { RecordType } from "../src/records.js";
import { fixture } from "./fixtures.js";

const directories: Record<RecordType, string> = {
  story: "work/items", prd: "product", adr: "decisions", note: "knowledge/inbox",
  research: "knowledge/research", brainstorm: "knowledge/brainstorming",
};

function repository() {
  const { fs, initialize } = fixture();
  initialize();

  function record(type: RecordType, id: string, title: string, body = "", fields: Record<string, unknown> = {}) {
    const metadata = stringify({ id, type, status: "pending", ...fields }).trimEnd();
    const directory = `/repo/docs/${directories[type]}`;
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(`${directory}/${id}.md`, `---\n${metadata}\n---\n\n# ${title}\n\n${body}\n`);
  }

  function call(...args: string[]) {
    let output = "";
    let error = "";
    const code = runCli(args, {
      fs, cwd: "/repo", output: (value) => { output = value; }, error: (value) => { error = value; },
    });
    return { code, output, error };
  }

  function json(...args: string[]) {
    const result = call(...args, "--json");
    expect(result.error).toBe("");
    expect(result.code).toBe(0);
    return JSON.parse(result.output);
  }

  return { fs, record, call, json };
}

describe("record lookup commands", () => {
  it("shows command-specific help outside a project", () => {
    const { fs } = fixture();
    const output: string[] = [];
    const options = { fs, cwd: "/templates", output: (message: string) => output.push(message) };
    expect(runCli(["knowledge", "--help"], options)).toBe(0);
    expect(output[0]).toContain('agentctl knowledge search "task claims" --type adr');
    expect(output[0]).toContain("show ID [ID ...] [--body | --fields LIST | --section LIST]");
    expect(output[0]).not.toContain("agentctl work");
    expect(runCli(["help", "work"], options)).toBe(0);
    expect(output[1]).toContain("--dependencies-of");
    expect(output[1]).toContain("agentctl work blockers");
  });

  it("ranks title matches ahead of body matches and returns bounded excerpts", () => {
    const { record, json, call } = repository();
    record("adr", "ADR-0001", "Repository workflow", `${"More context ".repeat(40)}Task claims change story state.`, { status: "accepted" });
    record("adr", "ADR-0002", "Task claims", "Use atomic locks.", { status: "accepted" });
    record("adr", "ADR-0003", "Task claims", "", { status: "proposed" });
    record("adr", "ADR-0004", "Partial match", "Task context", { status: "accepted" });
    const search = json("knowledge", "search", "TASK claims", "--type", "adr", "--status", "accepted");
    expect(search).toEqual({
      results: [
        { id: "ADR-0002", title: "Task claims", status: "accepted", type: "adr", excerpt: "" },
        { id: "ADR-0001", title: "Repository workflow", status: "accepted", type: "adr", excerpt: expect.stringContaining("Task claims change story state.") },
      ],
    });
    expect(search.results[1].excerpt.length).toBeLessThanOrEqual(162);
    expect(json("knowledge", "search", "claims atomic", "--fields", "id,excerpt").results)
      .toEqual([{ id: "ADR-0002", excerpt: "Use atomic locks." }]);
    expect(json("knowledge", "search", "accepted").results).toEqual([]);
    expect(json("knowledge", "search", "adr-0004").results[0].id).toBe("ADR-0004");
    expect(call("knowledge", "search", "ADR-0004", "--fields", "excerpt").output).toBe("-");
  });

  it("returns unlimited search results and only paginates on explicit limits", () => {
    const { record, call, json } = repository();
    for (let index = 1; index <= 12; index++) {
      record("note", `NOTE-${String(index).padStart(4, "0")}`, "Workflow note", "An observation.");
    }
    const search = json("knowledge", "search", "workflow");
    expect(search.results).toHaveLength(12);
    expect(Object.keys(search)).toEqual(["results"]);
    expect(json("knowledge", "search", "workflow", "--limit", "10")).toMatchObject({ total: 12, hasMore: true });
    expect(search.results[0].id).toBe("NOTE-0001");
    const list = json("knowledge", "list", "--limit=1", "--fields", "id,title");
    expect(list).toEqual({ results: [{ id: "NOTE-0001", title: "Workflow note" }], total: 12, hasMore: true });
    expect(call("knowledge", "search", "workflow", "--limit", "2").output)
      .toContain("Showing 2 of 12 matches.");
    expect(call("knowledge", "search", "no results").output).toBe("No matches.");
  });

  it("supports native slash-delimited regex and preserves ordinary literal discovery", () => {
    const { record, json, call } = repository();
    record("story", "STORY-0001", "Token counters", "Record usage.\n\nRead config.json.");
    record("story", "STORY-0002", "Estimate", "token only.\n\nRead configXjson.");
    record("story", "STORY-0003", "Other", "TOKEN USAGE");
    const ids = (...args: string[]) => json("work", "search", ...args, "--fields", "id").results.map(({ id }: { id: string }) => id);
    expect(ids("token usage")).toEqual(["STORY-0003", "STORY-0001"]);
    expect(ids("config.json")).toEqual(["STORY-0001"]);
    expect(ids("/token|usage/i")).toEqual(["STORY-0001", "STORY-0002", "STORY-0003"]);
    expect(ids("/TOKEN/")).toEqual(["STORY-0003"]);
    expect(ids("/token/")).toEqual(["STORY-0002"]);
    expect(ids("/^STORY-0002$/")).toEqual(["STORY-0002"]);
    expect(ids("/(?=.*token)(?=.*usage)/is")).toEqual(["STORY-0003"]);
    record("story", "STORY-0004", "Path", "See src/usage.ts.");
    expect(ids("/src\\/usage\\.ts/")).toEqual(["STORY-0004"]);
    for (const query of ["/[/i", "/token/ii", "/token/z", "/token"]) {
      expect(call("work", "search", query, "--json")).toMatchObject({ code: 1, output: "", error: expect.stringMatching(/regular expression/i) });
    }
  });

  it("scopes discovery and passages to validated canonical IDs before applying filters", () => {
    const { fs, record, json, call } = repository();
    record("story", "STORY-0043", "One", "token usage", { status: "pending" });
    record("story", "STORY-0049", "Two", "token usage", { status: "implemented", depends_on: ["STORY-0043"] });
    record("story", "STORY-0050", "Three", "token usage", { depends_on: ["STORY-0049"] });
    record("prd", "PRD-0021", "Product", "token usage");
    record("adr", "ADR-0001", "Decision", "token usage");
    expect(json("work", "search", "token usage", "--ids", "49,43,STORY-0043,0049", "--fields", "id"))
      .toEqual({ results: [{ id: "STORY-0043" }, { id: "STORY-0049" }] });
    expect(json("work", "search", "token", "--ids", "43,49", "--status", "implemented", "--fields", "id"))
      .toEqual({ results: [{ id: "STORY-0049" }] });
    expect(json("work", "search", "token", "--ids", "50", "--depends-on", "43", "--transitive", "--fields", "id"))
      .toEqual({ results: [{ id: "STORY-0050" }] });
    expect(json("knowledge", "search", "/token|usage/i", "--ids", "PRD-0021,ADR-0001", "--type", "prd", "--group-by", "none", "--fields", "id,match"))
      .toEqual({ results: [{ id: "PRD-0021", match: "token usage" }] });
    for (const [group, ids] of [["work", "43,9999"], ["work", "43,PRD-0021"], ["work", "43,"], ["work", "43,1.5"],
      ["knowledge", "PRD-0021,43"], ["knowledge", "PRD-0021,STORY-0043"], ["knowledge", "PRD-9999"]]) {
      expect(call(group, "search", "nonexistent", "--ids", ids, "--status", "unknown", "--json"))
        .toMatchObject({ code: 1, output: "", error: expect.any(String) });
    }
    const path = "/repo/docs/work/items/STORY-0043.md";
    fs.writeFileSync("/repo/docs/work/items/STORY-0043-copy.md", fs.readFileSync(path, "utf8"));
    expect(call("work", "search", "token", "--ids", "43,49", "--json"))
      .toMatchObject({ code: 1, output: "", error: expect.stringContaining("Multiple records use the ID STORY-0043") });
  });

  it("returns line-centric results, groups only after applying the passage limit, and supports projections", () => {
    const { fs, record, json, call } = repository();
    record("story", "STORY-0043", "First", "Measure actual token usage.\nNo matching text.\nReplace estimated token counts.\nusage usage.");
    record("story", "STORY-0049", "Second", "Token consumption.\nAnother token usage.");
    record("story", "STORY-0050", "Outside scope", "token");
    const args = ["work", "search", "/token|usage|estimate/i", "--ids", "49,43"];
    const rows = [
      { id: "STORY-0043", line: 9, match: "Measure actual token usage." },
      { id: "STORY-0043", line: 11, match: "Replace estimated token counts." },
      { id: "STORY-0043", line: 12, match: "usage usage." },
      { id: "STORY-0049", line: 9, match: "Token consumption." },
      { id: "STORY-0049", line: 10, match: "Another token usage." },
    ];
    expect(json(...args, "--group-by", "none")).toEqual({ results: rows });
    for (const row of rows) {
      const raw = fs.readFileSync("/repo/docs/work/items/" + row.id + ".md", "utf8");
      expect(raw.split("\n")[row.line - 1]).toBe(row.match);
    }
    expect(json(...args, "--group-by", "none", "--limit", "2")).toEqual({ results: rows.slice(0, 2), total: 5, hasMore: true });
    expect(json(...args, "--group-by", "id", "--limit", "4")).toEqual({
      results: [
        { id: "STORY-0043", matches: rows.slice(0, 3).map(({ line, match }) => ({ line, match })) },
        { id: "STORY-0049", matches: [{ line: 9, match: "Token consumption." }] },
      ],
      total: 5, hasMore: true,
    });
    expect(json(...args, "--group-by", "id")).toEqual({
      results: [
        { id: "STORY-0043", matches: rows.slice(0, 3).map(({ line, match }) => ({ line, match })) },
        { id: "STORY-0049", matches: rows.slice(3).map(({ line, match }) => ({ line, match })) },
      ],
    });
    expect(json(...args, "--group-by", "none", "--fields", "id,line", "--limit", "10"))
      .toEqual({ results: rows.map(({ id, line }) => ({ id, line })), total: 5, hasMore: false });
    expect(json(...args, "--group-by", "id", "--fields", "id,title", "--limit", "1"))
      .toEqual({ results: [{ id: "STORY-0043", title: "First" }], total: 5, hasMore: true });
    expect(call(...args, "--group-by", "none", "--limit", "1").output).toBe(
      "STORY-0043\t9\tMeasure actual token usage.\nShowing 1 of 5 matches. Increase --limit for more.");
    expect(call(...args, "--group-by", "id", "--limit", "1").output).toBe(
      "STORY-0043\n  9: Measure actual token usage.\nShowing 1 of 5 matches. Increase --limit for more.");
    expect(json("work", "search", "token usage", "--ids", "43,49", "--group-by", "none"))
      .toEqual({ results: [rows[0], rows[4]] });
    expect(json("work", "search", "STORY-0043", "--group-by", "none")).toEqual({ results: [] });
    expect(json("work", "search", "missing", "--group-by", "id", "--limit", "5")).toEqual({ results: [], total: 0, hasMore: false });
    expect(json("work", "search", "missing", "--group-by", "none")).toEqual({ results: [] });
  });

  it("handles CRLF, multiline regex, case flags, sticky and global flags, zero-width hits and bounded passages", () => {
    const { fs, record, json } = repository();
    const long = "a".repeat(350) + "TOKEN" + "😀".repeat(350);
    record("story", "STORY-0001", "Title", "## Arbitrary heading\nTOKEN usage\nestimate\n" + long);
    const path = "/repo/docs/work/items/STORY-0001.md";
    const raw = fs.readFileSync(path, "utf8");
    fs.writeFileSync(path, raw.replaceAll("\n", "\r\n"));
    const search = (query: string) => json("work", "search", query, "--group-by", "none").results;
    expect(search("/^## Arbitrary/m")).toEqual([{ id: "STORY-0001", line: 9, match: "## Arbitrary heading" }]);
    expect(search("/usage\\r?\\nestimate/")).toEqual([{ id: "STORY-0001", line: 10, match: "TOKEN usage\r\nestimate" }]);
    expect(search("/TOKEN/g")).toHaveLength(2);
    expect(search("/TOKEN/i")).toHaveLength(2);
    expect(search("/token/")).toEqual([]);
    expect(search("/TOKEN/y")).toEqual([]);
    expect(search("/(?=TOKEN)/gu")).toHaveLength(2);
    const passage = search("/TOKEN/")[1].match;
    expect(Array.from(passage).length).toBeLessThanOrEqual(240);
    expect(passage).toContain("TOKEN");
    expect(passage).toMatch(/^….*…$/u);
    expect(passage).not.toMatch(/[\uD800-\uDFFF]/u);
  });

  it("interrupts pathological native regex searches without emitting partial results", () => {
    const { record, call } = repository();
    record("story", "STORY-0001", "Safe", "a");
    record("story", "STORY-0002", "Expensive", "a".repeat(100) + "!");
    expect(call("work", "search", "/(a+)+$/", "--group-by", "none", "--json"))
      .toMatchObject({ code: 1, output: "", error: expect.stringContaining("execution budget") });
  }, 10_000);

  it.each([
    ["work", "search", "token", "--group-by", "title"],
    ["work", "search", "token", "--group-by", "none", "--fields", "matches"],
    ["work", "search", "token", "--group-by", "id", "--fields", "line"],
    ["work", "search", "token", "--group-by", "none", "--fields", "body"],
    ["work", "search", "token", "--fields", "line"],
    ["work", "search", "token", "--ids"],
    ["work", "list", "--ids", "1"],
    ["knowledge", "list", "--group-by", "id"],
    ["knowledge", "search", "token", "--group-by", "none", "--limit", "0"],
  ])("rejects invalid search options %j", (...args) => {
    const { call } = repository();
    expect(call(...args, "--json")).toMatchObject({ code: 1, output: "", error: expect.any(String) });
  });

  it("combines relationship and date filters without requiring dates on legacy records", () => {
    const { record, json } = repository();
    const links = { status: "accepted", related: ["PRD-0001", "NOTE-0001"], supersedes: ["ADR-0009"] };
    record("adr", "ADR-0001", "Storage", "", { ...links, created_at: "2024-02-29", accepted_at: "2024-03-10" });
    record("adr", "ADR-0002", "Storage", "", { ...links, created_at: "2024-03-01", accepted_at: "2024-03-11" });
    record("adr", "ADR-0003", "Storage", "", links);
    record("adr", "ADR-0004", "Storage", "", { ...links, supersedes: ["ADR-0010"], created_at: "2024-02-29", accepted_at: "2024-03-10" });
    record("note", "NOTE-0001", "A note", "", { source: "STORY-0001" });
    record("note", "NOTE-0002", "Another note", "", { source: "STORY-0002" });
    expect(json("knowledge", "search", "storage", "--type", "adr", "--status", "accepted",
      "--related-to", "PRD-0001", "--supersedes", "ADR-0009", "--created-since", "2024-02-29",
      "--created-before", "2024-03-01", "--accepted-since", "2024-03-10", "--accepted-before", "2024-03-11",
      "--fields", "id,created_at,accepted_at",
    ).results).toEqual([{ id: "ADR-0001", created_at: "2024-02-29", accepted_at: "2024-03-10" }]);
    expect(json("knowledge", "list", "--supersedes", "ADR-0009", "--fields", "id").results).toEqual([
      { id: "ADR-0001" }, { id: "ADR-0002" }, { id: "ADR-0003" },
    ]);
    expect(json("knowledge", "list", "--created-since", "2024-03-01", "--fields", "id").results).toEqual([{ id: "ADR-0002" }]);
    expect(json("knowledge", "list", "--accepted-before", "2024-03-11", "--fields", "id").results)
      .toEqual([{ id: "ADR-0001" }, { id: "ADR-0004" }]);
    expect(json("knowledge", "list", "--type", "note", "--source", "STORY-0001", "--fields", "id,source").results)
      .toEqual([{ id: "NOTE-0001", source: "STORY-0001" }]);
  });

  it("records a UTC creation date for new records", () => {
    const { json } = repository();
    const before = new Date().toISOString().slice(0, 10);
    const result = json("knowledge", "add", "--type", "adr", "--title", "New decision");
    const after = new Date().toISOString().slice(0, 10);
    const createdAt = json("knowledge", "show", result.id)[result.id].created_at;
    expect([before, after]).toContain(createdAt);
    expect(json("knowledge", "list", "--created-since", before, "--fields", "id,created_at").results)
      .toEqual([{ id: result.id, created_at: createdAt }]);
  });

  it("creates and discovers research and brainstorming in existing projects", () => {
    const { fs, json } = repository();
    for (const directory of ["research", "brainstorming"]) {
      const path = `/repo/docs/knowledge/${directory}`;
      fs.unlinkSync(`${path}/README.md`);
      fs.rmdirSync(path);
    }

    const research = json("knowledge", "add", "--type", "research", "--title", "Storage options");
    expect(research).toEqual({
      id: "RESEARCH-0001", status: "draft", file: "/repo/docs/knowledge/research/RESEARCH-0001-storage-options.md",
    });
    expect(json("knowledge", "show", research.id, "--body")[research.id]).toContain("## Sources");
    expect(json("knowledge", "show", research.id, "--body")[research.id]).toContain("## Findings");
    fs.writeFileSync(research.file, fs.readFileSync(research.file, "utf8") + "\nSQLite supports atomic commits.\n");

    const brainstorm = json("knowledge", "add", "--type", "brainstorm", "--title", "Explore storage designs", "--related", research.id);
    expect(brainstorm).toEqual({
      id: "BRAINSTORM-0001", status: "draft", file: "/repo/docs/knowledge/brainstorming/BRAINSTORM-0001-explore-storage-designs.md",
    });
    expect(json("knowledge", "show", brainstorm.id)[brainstorm.id].related).toEqual([research.id]);
    expect(json("knowledge", "show", brainstorm.id, "--body")[brainstorm.id]).toContain("## Ideas set aside and why");
    expect(fs.readFileSync("/repo/docs/knowledge/research/README.md", "utf8")).toContain("[RESEARCH-0001: Storage options]");
    expect(fs.readFileSync("/repo/docs/knowledge/brainstorming/README.md", "utf8")).toContain("[BRAINSTORM-0001: Explore storage designs]");

    expect(json("knowledge", "search", "storage", "--fields", "id").results)
      .toEqual(expect.arrayContaining([{ id: research.id }, { id: brainstorm.id }]));
    expect(json("knowledge", "search", "atomic", "--type", "research").results)
      .toMatchObject([{ id: research.id, excerpt: "SQLite supports atomic commits." }]);
    expect(json("knowledge", "list", "--type", "brainstorm", "--related-to", research.id, "--fields", "id").results)
      .toEqual([{ id: brainstorm.id }]);
    expect(json("knowledge", "show", brainstorm.id, "--body")[brainstorm.id]).toContain("# Explore storage designs");
    expect(json("status").records).toMatchObject({ research: 1, brainstorms: 1 });

    const adr = json("knowledge", "add", "--type", "adr", "--title", "Choose SQLite",
      "--related", `${research.id}, ${brainstorm.id}`);
    expect(json("knowledge", "show", adr.id)[adr.id].related).toEqual([research.id, brainstorm.id]);
    expect(json("knowledge", "list", "--type", "adr", "--related-to", brainstorm.id, "--fields", "id").results)
      .toEqual([{ id: adr.id }]);
  });

  it("rejects invalid related IDs before creating a knowledge record", () => {
    const { call, json } = repository();
    const add = ["knowledge", "add", "--type", "research", "--title", "Storage options"];
    expect(call(...add, "--related", "ADR-9999")).toMatchObject({ code: 1, error: "Unknown related record: ADR-9999" });
    expect(call(...add, "--related", "ADR-0001,")).toMatchObject({ code: 1, error: expect.stringContaining("comma-separated") });
    expect(json("knowledge", "list", "--type", "research").results).toEqual([]);
  });

  it("searches stories and uses the scheduler's default priority", () => {
    const { record, json } = repository();
    record("story", "STORY-0001", "Current workflow", "", { parent: "PRD-0001" });
    record("story", "STORY-0002", "Future workflow", "", { parent: "PRD-0001", priority: 2 });
    record("story", "STORY-0003", "Another workflow", "", { parent: "PRD-0002", priority: 3 });
    record("story", "STORY-0004", "Finished workflow", "", { parent: "PRD-0001", status: "implemented" });
    expect(json("work", "search", "workflow", "--priority", "3", "--parent", "PRD-0001", "--status", "pending",
      "--fields", "id,title",
    ).results).toEqual([{ id: "STORY-0001", title: "Current workflow" }]);
    expect(json("knowledge", "search", "workflow").results).toEqual([]);
  });

  it("walks story dependencies in both directions with optional transitive lookup and field selection", () => {
    const { record, json, call } = repository();
    record("story", "STORY-0001", "Foundation", "Foundation details.", { status: "implemented" });
    record("story", "STORY-0002", "Follow-up", "Follow-up details.", { depends_on: ["STORY-0001"] });
    record("story", "STORY-0003", "Leaf", "", { blocked_by: ["STORY-0002", "STORY-9999"] });
    record("story", "STORY-0004", "Other", "");
    expect(json("work", "list", "--depends-on", "STORY-0001", "--fields", "id").results).toEqual([{ id: "STORY-0002" }]);
    expect(json("work", "list", "--depends-on", "STORY-0001", "--transitive", "--fields", "id").results)
      .toEqual([{ id: "STORY-0002" }, { id: "STORY-0003" }]);
    expect(json("work", "list", "--dependencies-of", "STORY-0003", "--fields", "id,title,body").results)
      .toEqual([{ id: "STORY-0002", title: "Follow-up", body: "# Follow-up\n\nFollow-up details.\n" }]);
    expect(json("work", "list", "--dependencies-of", "STORY-0003", "--status", "implemented", "--transitive", "--fields", "id").results)
      .toEqual([{ id: "STORY-0001" }]);
    expect(call("work", "list", "--dependencies-of", "STORY-0002", "--fields", "id,title,body").output)
      .toBe("STORY-0001\tFoundation\n# Foundation\n\nFoundation details.");
  });

  it("avoids revisiting cyclic or duplicate dependencies", () => {
    const { record, json } = repository();
    record("story", "STORY-0001", "One", "", { depends_on: ["STORY-0002", "STORY-0002"] });
    record("story", "STORY-0002", "Two", "", { depends_on: ["STORY-0003", "STORY-0001"] });
    record("story", "STORY-0003", "Three", "", { depends_on: ["STORY-0001"] });
    for (const flag of ["--depends-on", "--dependencies-of"]) {
      expect(json("work", "list", flag, "STORY-0001", "--transitive", "--fields", "id").results)
        .toEqual([{ id: "STORY-0002" }, { id: "STORY-0003" }]);
    }
  });

  it("reports the task claimer's blockers without claiming the story", () => {
    const { record, call, json } = repository();
    record("prd", "PRD-0001", "Product");
    record("story", "STORY-0001", "Ready to claim", "", { parent: "PRD-0001" });
    record("story", "STORY-0002", "Blocked", "", {
      parent: "PRD-0001", blocked: true, depends_on: ["STORY-0001"], blocked_by: ["STORY-9999"],
    });
    const blockers = json("work", "blockers", "STORY-0002");
    expect(blockers).toEqual({
      "STORY-0002": ["Explicitly blocked (no reason provided)", "Waiting for STORY-0001 [pending]", "Missing dependency: STORY-9999"],
    });
    const claim = call("task", "claim", "STORY-0002", "--json");
    expect(claim.code).toBe(2);
    expect(JSON.parse(claim.output).blocked).toEqual([{ id: "STORY-0002", reasons: blockers["STORY-0002"] }]);
    expect(json("work", "show", "STORY-0002")["STORY-0002"].status).toBe("pending");
    expect(call("work", "blockers", "STORY-0001").output).toBe("No blockers for STORY-0001.");
  });

  it("batches canonical and numeric IDs, deduplicates them, and includes unblocked stories", () => {
    const { fs, record, call, json } = repository();
    record("prd", "PRD-0001", "Product");
    record("story", "STORY-0054", "Blocked", "", { parent: "PRD-0001", blocked: true, blocked_reason: "Awaiting approval" });
    record("story", "STORY-0055", "Clear", "", { parent: "PRD-0001" });
    record("story", "STORY-10000", "Large ID", "", { parent: "PRD-0001", status: "deferred" });
    const before = fs.readFileSync("/repo/docs/work/items/STORY-0054.md", "utf8");
    const expected = { "STORY-0054": ["Awaiting approval"], "STORY-0055": [], "STORY-10000": [] };
    expect(json("work", "blockers", "54", "STORY-0055", "0054", "10000")).toEqual(expected);
    expect(json("work", "blockers", "54")).toEqual({ "STORY-0054": ["Awaiting approval"] });
    expect(json("work", "blockers", "55")).toEqual({ "STORY-0055": [] });
    expect(call("work", "blockers", "54", "55").output).toBe("STORY-0054: Awaiting approval\nNo blockers for STORY-0055.");
    expect(fs.readFileSync("/repo/docs/work/items/STORY-0054.md", "utf8")).toBe(before);
    expect(json("work", "show", "STORY-0054")["STORY-0054"].status).toBe("pending");
  });

  it("discovers only blocked pending/ready stories, even with active work", () => {
    const { record, json } = repository();
    record("prd", "PRD-0001", "Product");
    record("story", "STORY-0001", "Clear", "", { parent: "PRD-0001" });
    record("story", "STORY-0002", "Pending dependency", "", { parent: "PRD-0001", depends_on: ["STORY-0001"] });
    record("story", "STORY-0003", "Ready but blocked", "", { parent: "PRD-0001", status: "ready", blocked: true, blocked_reason: "External approval" });
    for (const [index, status] of ["proposed", "deferred", "implemented", "in-progress", "accepted", "completed"].entries()) {
      record("story", `STORY-000${index + 4}`, status, "", { parent: "PRD-0001", status, blocked: true, blocked_reason: status });
    }
    expect(json("work", "blockers")).toEqual({
      "STORY-0002": ["Waiting for STORY-0001 [pending]"],
      "STORY-0003": ["External approval"],
    });
    expect(json("work", "blockers", "5")).toEqual({ "STORY-0005": ["deferred"] });
  });

  it("returns an empty map for an empty or unblocked queue", () => {
    const { record, call, json } = repository();
    expect(json("work", "blockers")).toEqual({});
    record("prd", "PRD-0001", "Product");
    record("story", "STORY-0001", "Clear", "", { parent: "PRD-0001" });
    expect(json("work", "blockers")).toEqual({});
    expect(call("work", "blockers").output).toBe("No blocked pending/ready stories.");
  });

  it("rejects unknown, malformed, and ambiguous IDs without partial output", () => {
    const { fs, record, call } = repository();
    record("prd", "PRD-0001", "Product");
    record("story", "STORY-0001", "Clear", "", { parent: "PRD-0001" });
    expect(call("work", "blockers", "1", "9999", "--json")).toMatchObject({
      code: 1, output: "", error: expect.stringContaining("Unknown story: STORY-9999"),
    });
    for (const id of ["", "1.5", "PRD-0001", "STORY-1", "1,2", "next"]) {
      expect(call("work", "blockers", id, "--json")).toMatchObject({
        code: 1, output: "", error: expect.stringContaining("Invalid story ID"),
      });
    }
    const path = "/repo/docs/work/items/STORY-0001.md";
    fs.writeFileSync("/repo/docs/work/items/STORY-0001-copy.md", fs.readFileSync(path, "utf8"));
    for (const ids of [[], ["1"]]) {
      expect(call("work", "blockers", ...ids, "--json")).toMatchObject({
        code: 1, output: "", error: expect.stringContaining("Multiple stories use the ID STORY-0001"),
      });
    }
  });

  it("supports numeric story lookups and dependency anchors without changing mixed-type lookups", () => {
    const { record, json, call } = repository();
    record("prd", "PRD-0001", "Product");
    record("story", "STORY-0001", "First", "", { parent: "PRD-0001" });
    record("story", "STORY-0002", "Second", "", { parent: "PRD-0001", depends_on: ["STORY-0001"] });
    expect(json("work", "show", "0001")["STORY-0001"]).toEqual(json("work", "show", "STORY-0001")["STORY-0001"]);
    expect(json("work", "list", "--depends-on", "1", "--fields", "id").results).toEqual([{ id: "STORY-0002" }]);
    expect(json("work", "list", "--dependencies-of", "2", "--fields", "id").results).toEqual([{ id: "STORY-0001" }]);
    expect(call("knowledge", "show", "1", "--json").code).toBe(1);
    expect(call("work", "show", "PRD-0001", "--json").code).toBe(1);
  });

  it("returns minimal creation receipts and keeps the full saved records readable", () => {
    const { json } = repository();
    const prd = json("knowledge", "add", "--type", "prd", "--title", "Product", "--section", "problem=Long description");
    expect(prd).toEqual({ id: "PRD-0001", status: "proposed", file: "/repo/docs/product/PRD-0001-product.md" });
    const story = json("work", "add", "--title", "Feature", "--parent", prd.id, "--section", "outcome=Long outcome");
    expect(story).toEqual({ id: "STORY-0001", status: "pending", file: "/repo/docs/work/items/STORY-0001-feature.md" });
    const note = json("knowledge", "capture", "Discovery", "--source", story.id, "--section", "discovery=Long discovery");
    expect(note).toEqual({ id: "NOTE-0001", status: "inbox", file: "/repo/docs/knowledge/inbox/NOTE-0001-discovery.md" });
    expect(json("knowledge", "show", prd.id, "--body")[prd.id]).toContain("Long description");
    expect(json("work", "show", "1", "--body")["STORY-0001"]).toContain("Long outcome");
    expect(json("knowledge", "show", note.id, "--body")[note.id]).toContain("Long discovery");
  });

  it("reads a body directly with the new JSON contracts and unchanged plain output", () => {
    const { record, call, json } = repository();
    record("adr", "ADR-0001", "Use SQLite", "## Decision\n\nUse SQLite.");
    record("story", "STORY-0001", "Add storage", "", { parent: "PRD-0001" });
    const body = "# Use SQLite\n\n## Decision\n\nUse SQLite.\n";
    expect(call("knowledge", "show", "ADR-0001", "--body").output).toBe(body);
    expect(json("knowledge", "show", "ADR-0001", "--body")).toEqual({ "ADR-0001": body });
    expect(call("knowledge", "show", "ADR-0001").output).toMatch(/^---\nid: ADR-0001\n/);
    expect(json("knowledge", "show", "ADR-0001")).toEqual({ "ADR-0001": {
      type: "adr", title: "Use SQLite", status: "pending", file: "/repo/docs/decisions/ADR-0001.md", body,
    } });
    expect(call("work", "show", "STORY-0001", "--body").output).toBe("# Add storage\n\n\n");
    expect(json("knowledge", "list")).toEqual({ results: [{ id: "ADR-0001", title: "Use SQLite", type: "adr", status: "pending" }] });
    expect(json("work", "list")).toEqual({ results: [{ id: "STORY-0001", title: "Add storage", status: "pending", parent: "PRD-0001" }] });
  });

  it("batches records in request order with canonical IDs and stable projection objects", () => {
    const { fs, record, json, call } = repository();
    record("story", "STORY-0054", "Cache", "Cache outcome.", { parent: "PRD-0001", blocked: true, blocked_reason: "Approval", custom: { owner: "Team A" } });
    record("story", "STORY-0055", "Logging", "Log outcome.", { status: "implemented" });
    record("prd", "PRD-0001", "Product", "Product requirements.");
    record("adr", "ADR-0001", "Decision", "Decision details.");
    const full = json("work", "show", "55", "0054", "STORY-0055", "54");
    expect(Object.keys(full)).toEqual(["STORY-0055", "STORY-0054"]);
    expect(full["STORY-0054"]).toEqual({
      type: "story", title: "Cache", status: "pending", parent: "PRD-0001",
      blocked: true, blocked_reason: "Approval", custom: { owner: "Team A" },
      file: "/repo/docs/work/items/STORY-0054.md", body: "# Cache\n\nCache outcome.\n",
    });
    expect(json("work", "show", "54")).toEqual({ "STORY-0054": full["STORY-0054"] });
    expect(json("work", "show", "54", "55", "--fields", "status")).toEqual({
      "STORY-0054": { status: "pending" }, "STORY-0055": { status: "implemented" },
    });
    expect(json("work", "show", "54", "--fields", "status")).toEqual({ "STORY-0054": { status: "pending" } });
    expect(json("work", "show", "54", "55", "--fields", "parent,blocked_reason")).toEqual({
      "STORY-0054": { parent: "PRD-0001", blocked_reason: "Approval" },
      "STORY-0055": { parent: null, blocked_reason: null },
    });
    expect(json("work", "show", "54", "--fields", "id,file")).toEqual({
      "STORY-0054": { id: "STORY-0054", file: "/repo/docs/work/items/STORY-0054.md" },
    });
    expect(json("work", "show", "54", "55", "--body")).toEqual({
      "STORY-0054": "# Cache\n\nCache outcome.\n", "STORY-0055": "# Logging\n\nLog outcome.\n",
    });
    expect(Object.keys(json("knowledge", "show", "PRD-0001", "ADR-0001", "PRD-0001"))).toEqual(["PRD-0001", "ADR-0001"]);
    expect(call("work", "show", "54").output).toBe(fs.readFileSync("/repo/docs/work/items/STORY-0054.md", "utf8"));
    expect(call("work", "show", "54", "55", "--body").output).toBe(
      "<!-- STORY-0054 -->\n# Cache\n\nCache outcome.\n\n\n---\n\n<!-- STORY-0055 -->\n# Logging\n\nLog outcome.\n",
    );
    expect(call("work", "show", "54", "55", "--fields", "status").output).toBe(
      "<!-- STORY-0054 -->\npending\n\n---\n\n<!-- STORY-0055 -->\nimplemented",
    );
  });

  it("preserves conflicting custom frontmatter separately from canonical fields", () => {
    const { record, json } = repository();
    record("adr", "ADR-0001", "Canonical title", "Canonical body.", {
      title: "Custom title", file: "Custom path", body: "Custom body", frontmatter: { source: "Custom value" },
    });
    expect(json("knowledge", "show", "ADR-0001")).toEqual({
      "ADR-0001": {
        type: "adr", title: "Canonical title", status: "pending", file: "/repo/docs/decisions/ADR-0001.md",
        body: "# Canonical title\n\nCanonical body.\n",
        frontmatter: { title: "Custom title", file: "Custom path", body: "Custom body", frontmatter: { source: "Custom value" } },
      },
    });
  });

  it("rejects invalid batches before emitting any output", () => {
    const { fs, record, call } = repository();
    record("story", "STORY-0001", "One");
    record("prd", "PRD-0001", "Product");
    for (const args of [
      ["work", "show"], ["work", "show", "1", "9999"], ["work", "show", "1", "1.5"],
      ["work", "show", "1", "PRD-0001"], ["knowledge", "show", "PRD-0001", "STORY-0001"],
      ["knowledge", "show", "1"], ["work", "show", "1", "--body", "--fields", "status"],
      ["work", "show", "1", "--fields", "unknown"], ["work", "show", "1", "--fields", "excerpt"],
    ]) {
      expect(call(...args, "--json")).toMatchObject({ code: 1, output: "", error: expect.any(String) });
      expect(call(...args)).toMatchObject({ code: 1, output: "" });
    }
    fs.writeFileSync("/repo/docs/work/items/STORY-0001-duplicate.md", fs.readFileSync("/repo/docs/work/items/STORY-0001.md", "utf8"));
    expect(call("work", "show", "1", "--json")).toMatchObject({
      code: 1, output: "", error: expect.stringContaining("Multiple records use the ID STORY-0001"),
    });
  });

  it("keeps a results envelope with pagination metadata only for limited queries", () => {
    const { record, json } = repository();
    for (const group of ["work", "knowledge"]) {
      expect(json(group, "list")).toEqual({ results: [] });
      expect(json(group, "list", "--limit", "1")).toEqual({ results: [], total: 0, hasMore: false });
      expect(json(group, "search", "none")).toEqual({ results: [] });
      expect(json(group, "search", "none", "--limit", "1")).toEqual({ results: [], total: 0, hasMore: false });
    }
    record("story", "STORY-0001", "Cache");
    record("story", "STORY-0002", "Cache");
    record("adr", "ADR-0001", "Cache");
    for (const [group, ids] of [["work", ["STORY-0001", "STORY-0002"]], ["knowledge", ["ADR-0001"]]] as const) {
      const results = ids.map((id) => ({ id }));
      expect(json(group, "list", "--fields", "id")).toEqual({ results });
      expect(json(group, "list", "--fields", "id", "--limit", "1")).toEqual({
        results: results.slice(0, 1), total: results.length, hasMore: results.length > 1,
      });
      expect(json(group, "search", "cache", "--fields", "id")).toEqual({ results });
      expect(json(group, "search", "cache", "--fields", "id", "--limit", "10")).toEqual({ results, total: results.length, hasMore: false });
      expect(json(group, "list", "--fields", "id,status")).toEqual({ results: ids.map((id) => ({ id, status: "pending" })) });
    }
  });

  it("offers bounded summaries with authored precedence and type-specific fallback", () => {
    const { record, json } = repository();
    record("story", "STORY-0001", "One", "Background.\n\n## Outcome\n\n**Specific** outcome.\n\n## Acceptance criteria\n\nOther detail.");
    record("story", "STORY-0002", "Two", "Body detail.", { summary: "Authored summary." });
    record("story", "STORY-0003", "Three", "## Outcome\n\n" + "x".repeat(600));
    record("story", "STORY-0004", "Empty", "## Outcome\n\n## Acceptance criteria");
    record("adr", "ADR-0001", "Decision", "## Context\n\nBackground.\n\n## Decision\n\nUse SQLite.");
    expect(json("work", "list", "--fields", "id,summary")).toEqual({ results: [
      { id: "STORY-0001", summary: "Specific outcome." },
      { id: "STORY-0002", summary: "Authored summary." },
      { id: "STORY-0003", summary: "x".repeat(399) + "…" },
      { id: "STORY-0004", summary: null },
    ] });
    expect(json("work", "show", "2", "1", "--fields", "summary")).toEqual({
      "STORY-0002": { summary: "Authored summary." }, "STORY-0001": { summary: "Specific outcome." },
    });
    expect(json("knowledge", "search", "SQLite", "--fields", "id,summary,excerpt").results).toEqual([
      { id: "ADR-0001", summary: "Use SQLite.", excerpt: "Use SQLite." },
    ]);
  });

  it("retrieves selected Markdown sections in batches with null for missing and empty text for empty sections", () => {
    const { record, json, call } = repository();
    record("story", "STORY-0001", "One", "## Outcome\n\nDo it.\n\n### Nested\n\n```md\n## Fake\n```\n\n## Acceptance criteria\n\n- Pass\n\n## Notes\n\nKeep out.");
    record("story", "STORY-0002", "Two", "## Outcome\n\n## Notes\n\nOther.");
    expect(json("work", "show", "1", "2", "--section", "outcome,acceptance-criteria")).toEqual({
      "STORY-0001": { outcome: "Do it.\n\n### Nested\n\n```md\n## Fake\n```", "acceptance-criteria": "- Pass" },
      "STORY-0002": { outcome: "", "acceptance-criteria": null },
    });
    expect(json("work", "show", "1", "--section", "notes")).toEqual({ "STORY-0001": { notes: "Keep out." } });
    expect(call("work", "show", "1", "--section", "outcome", "--body", "--json").code).toBe(1);
    expect(call("work", "show", "1", "--section-file", "outcome=file", "--json").code).toBe(1);
    expect(call("work", "show", "1", "--section", "outcome", "--fields", "summary", "--json").code).toBe(1);
    record("adr", "ADR-0001", "Indented code", "## Decision\n\n    const x = 1;\n\n## Context\n\nExtra.");
    expect(json("knowledge", "show", "ADR-0001", "--section", "decision", "--section", "context")).toEqual({
      "ADR-0001": { decision: "    const x = 1;", context: "Extra." },
    });
    record("story", "STORY-0003", "Duplicate", "## Outcome\n\nFirst.\n\n## Outcome\n\nSecond.");
    expect(call("work", "show", "1", "3", "--section", "outcome", "--json")).toMatchObject({ code: 1, output: "", error: expect.stringContaining("Ambiguous section") });
  });

  it("accepts authored summaries on all creation commands and rejects invalid summaries", () => {
    const { json, call } = repository();
    const prd = json("knowledge", "add", "--type", "prd", "--title", "Product", "--summary", "Product summary");
    const story = json("work", "add", "--title", "Story", "--parent", prd.id, "--summary", "Story summary");
    const note = json("knowledge", "capture", "Note", "--source", story.id, "--summary", "Note summary");
    expect(json("knowledge", "show", prd.id, note.id, "--fields", "summary")).toEqual({
      [prd.id]: { summary: "Product summary" }, [note.id]: { summary: "Note summary" },
    });
    expect(json("work", "show", story.id, "--fields", "summary")).toEqual({ [story.id]: { summary: "Story summary" } });
    expect(call("work", "add", "--title", "Bad", "--parent", prd.id, "--summary", "x".repeat(401)).code).toBe(1);
    expect(call("knowledge", "capture", "Bad", "--source", story.id, "--summary", " ").code).toBe(1);
  });

  it.each([
    [["knowledge", "search", " "], "Search text must not be empty"],
    [["knowledge", "list", "--status"], "--status requires a value"],
    [["knowledge", "list", "--accepted-since", "2025-02-29"], "valid YYYY-MM-DD date"],
    [["knowledge", "list", "--limit", "0"], "positive integer"],
    [["knowledge", "list", "--fields", "id,typo"], "Unknown result field: typo"],
    [["knowledge", "show", "ADR-0001", "--section", "Decision"], "lowercase section names"],
    [["work", "list", "--priority", "6"], "integer from 1 to 5"],
    [["work", "list", "--transitive"], "--transitive requires"],
    [["work", "list", "--depends-on", "STORY-0001", "--dependencies-of", "STORY-0002"], "Use either"],
    [["work", "list", "--dependencies-of", "STORY-9999"], "Unknown story: STORY-9999"],
  ])("reports invalid query arguments %j", (args, message) => {
    const { call } = repository();
    expect(call(...args)).toMatchObject({ code: 1, error: expect.stringContaining(message) });
  });
});
