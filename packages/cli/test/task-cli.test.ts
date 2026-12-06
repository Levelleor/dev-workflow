import { describe, expect, it, vi } from "vitest";
import { fixture } from "./fixtures.js";
import { runCli } from "../src/cli.js";
import { addRecord, findRecord } from "../src/records.js";

describe("task CLI", () => {
  it("prints compact claim metadata and gets the full context in a separate command", () => {
    const { fs, initialize } = fixture();
    initialize();
    const prd = addRecord(fs, "/repo", { type: "prd", title: "Product" });
    addRecord(fs, "/repo", { type: "story", title: "Create feature", parent: prd.id });
    const output: string[] = [];
    const errors: string[] = [];
    const cli = (args: string[]) => runCli(args, {
      fs, cwd: "/repo", runner: () => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 1 }), output: (text) => output.push(text), error: (text) => errors.push(text),
    });
    expect(cli(["task", "claim", "next"])).toBe(0);
    expect(output.at(-1)).toContain("Claimed STORY-0001");
    expect(output.at(-1)).not.toContain("Project context (included)");
    expect(cli(["task", "getcontext"])).toBe(0);
    expect(output.at(-1)).toContain("Project context (included)");
    expect(output.at(-1)).toContain("Create feature");
    expect(cli(["task", "claim", "next", "--json"])).toBe(2);
    const unavailable = JSON.parse(output.at(-1)!);
    expect(unavailable.code).toBe("TASK_IN_PROGRESS");
    expect(cli(["task", "getcontext", "--json"])).toBe(0);
    expect(JSON.parse(output.at(-1)!)).toEqual({ id: "STORY-0001", prompt: expect.stringContaining("Status: in-progress.") });
    expect(cli(["task", "complete"])).toBe(0);
    expect(cli(["task", "claim", "next"])).toBe(2);
    expect(output.at(-1)).toContain("No pending/ready tasks");
    expect(errors).toEqual([]);
  });

  it("explains usage via built-in help without project context", () => {
    const { fs } = fixture();
    const output: string[] = [];
    expect(runCli(["help", "task", "claim"], { fs, cwd: "/repo", runner: () => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 1 }), output: (text) => output.push(text) })).toBe(0);
    expect(output[0]).toContain("task claim next");
    expect(output[0]).toContain("Dependencies must be");
  });
});

describe("explicit ID CLI consistency", () => {
  it("supports positional IDs across claim, getcontext and complete with JSON output", () => {
    const { fs, initialize } = fixture();
    initialize();
    const prd = addRecord(fs, "/repo", { type: "prd", title: "Product" });
    const task = addRecord(fs, "/repo", { type: "story", title: "Chosen task", parent: prd.id });
    const output: string[] = [];
    const errors: string[] = [];
    const run = (argv: string[]) => runCli(argv, {
      fs, cwd: "/repo", runner: () => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 1 }), output: (value) => output.push(value), error: (value) => errors.push(value),
    });
    expect(run(["task", "claim", task.id, "--json"])).toBe(0);
    expect(JSON.parse(output.at(-1)!)).toEqual({
      ok: true, task: { id: task.id, title: "Chosen task", status: "in-progress" },
    });
    expect(run(["task", "getcontext", task.id, "--json"])).toBe(0);
    expect(JSON.parse(output.at(-1)!)).toEqual({ id: task.id, prompt: expect.stringContaining("Status: in-progress.") });
    expect(run(["task", "complete", task.id, "--json"])).toBe(0);
    expect(JSON.parse(output.at(-1)!)).toMatchObject({ ok: true, id: task.id, status: "implemented", verification: { passed: true } });
    expect(errors).toEqual([]);
  });

  it("uses the same unavailable diagnostic for explicit and next claims", () => {
    const { fs, initialize } = fixture();
    initialize();
    const output: string[] = [];
    const run = (argv: string[]) => runCli(argv, { fs, cwd: "/repo", runner: () => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 1 }), output: (value) => output.push(value) });
    expect(run(["task", "claim", "STORY-9999", "--json"])).toBe(2);
    expect(JSON.parse(output.at(-1)!).code).toBe("UNKNOWN_TASK");
    expect(run(["task", "claim", "next", "--json"])).toBe(2);
    expect(JSON.parse(output.at(-1)!).code).toBe("NO_PENDING_TASKS");
  });

  it("rejects mixed task ID syntax and extra positional arguments", () => {
    const { fs, initialize } = fixture();
    initialize();
    const errors: string[] = [];
    const run = (argv: string[]) => runCli(argv, { fs, cwd: "/repo", error: (value) => errors.push(value) });
    expect(run(["task", "claim", "--id", "STORY-0001"])).toBe(1);
    expect(errors.at(-1)).toContain("positional");
    expect(run(["task", "getcontext", "STORY-0001", "STORY-0002"])).toBe(1);
    expect(errors.at(-1)).toContain("Usage:");
    expect(run(["task", "claim", "next", "STORY-0001"])).toBe(1);
  });
});

it("returns a structured completion failure and leaves the story in progress", () => {
  const { fs, initialize } = fixture();
  initialize();
  const prd = addRecord(fs, "/repo", { type: "prd", title: "Product" });
  const task = addRecord(fs, "/repo", { type: "story", title: "Test failure", parent: prd.id });
  const output: string[] = [];
  const run = (argv: string[]) => runCli(argv, { fs, cwd: "/repo", output: (value) => output.push(value),
    runner: () => ({ exitCode: 1, stdout: "", stderr: "test failed", durationMs: 5 }) });
  expect(run(["task", "claim", task.id])).toBe(0);
  expect(run(["task", "complete", task.id, "--skip-verification"])).toBe(1);
  expect(run(["task", "complete", task.id, "--json"])).toBe(1);
  expect(JSON.parse(output.at(-1)!)).toMatchObject({ ok: false, id: task.id, status: "in-progress",
    code: "VERIFICATION_FAILED", verification: { passed: false, checks: [{ stderr: "test failed" }] } });
  expect(fs.readFileSync(task.file, "utf8")).toContain("status: in-progress");
});

it("projects completion receipts without changing verification enforcement or task state", () => {
  const { fs, initialize } = fixture();
  initialize();
  const prd = addRecord(fs, "/repo", { type: "prd", title: "Product" });
  const stories = ["Compact", "Verbose", "Plain", "Verbose plain"].map((title) =>
    addRecord(fs, "/repo", { type: "story", title, parent: prd.id }));
  const output: string[] = [];
  const runner = vi.fn(() => ({ exitCode: 0, stdout: "successful stdout", stderr: "successful stderr", durationMs: 12 }));
  const run = (...argv: string[]) => {
    output.length = 0;
    return runCli(argv, { fs, cwd: "/repo", runner, output: (value) => output.push(value), error: () => {} });
  };
  const [compact, verbose, plain, verbosePlain] = stories;
  expect(run("task", "claim", compact.id)).toBe(0);
  expect(run("task", "complete", compact.id, "--verbose=false", "--json")).toBe(1);
  expect(run("task", "complete", compact.id, "--skip-verification", "--verbose")).toBe(1);
  expect(runner).not.toHaveBeenCalled();
  expect(findRecord(fs, "/repo", compact.id).status).toBe("in-progress");
  expect(run("task", "complete", compact.id, "--json")).toBe(0);
  expect(JSON.parse(output[0])).toEqual({ ok: true, id: compact.id, status: "implemented",
    verification: { selection: "all", passed: true, checks: [{ name: "scaffold", passed: true }] } });
  expect(run("task", "claim", verbose.id)).toBe(0);
  expect(run("task", "complete", "--verbose", verbose.id, "--json")).toBe(0);
  expect(JSON.parse(output[0])).toEqual({ ok: true, id: verbose.id, status: "implemented",
    verification: { selection: "all", passed: true, checks: [{ name: "scaffold", command: "npm test",
      timeoutSeconds: 5, passed: true, exitCode: 0, stdout: "successful stdout", stderr: "successful stderr",
      durationMs: 12, timedOut: false }] } });
  expect(run("task", "claim", plain.id)).toBe(0);
  expect(run("task", "complete", plain.id)).toBe(0);
  expect(output).toEqual(["[PASS] scaffold", expect.stringContaining("marked implemented")]);
  expect(run("task", "claim", verbosePlain.id)).toBe(0);
  expect(run("task", "complete", verbosePlain.id, "--verbose")).toBe(0);
  expect(output).toEqual(["[PASS] scaffold (12ms)", "successful stdout", "successful stderr", expect.stringContaining("marked implemented")]);
  expect(runner).toHaveBeenCalledTimes(4);
  for (const story of stories) expect(findRecord(fs, "/repo", story.id).status).toBe("implemented");
});

it("does not fabricate verification receipts for a completion rejected before execution", () => {
  const { fs, initialize } = fixture();
  initialize();
  const prd = addRecord(fs, "/repo", { type: "prd", title: "Product" });
  const story = addRecord(fs, "/repo", { type: "story", title: "Missing baseline", parent: prd.id });
  const output: string[] = [];
  const runner = vi.fn(() => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 1 }));
  const run = (...argv: string[]) => runCli(argv, { fs, cwd: "/repo", runner, output: (v) => output.push(v) });
  expect(run("task", "claim", story.id)).toBe(0);
  fs.unlinkSync("/repo/.agentctl/runtime/task-claim.json");
  for (const flags of [[], ["--verbose"]]) {
    expect(run("task", "complete", story.id, "--json", ...flags)).toBe(1);
    const result = JSON.parse(output.at(-1)!);
    expect(result).toMatchObject({ ok: false, id: story.id, status: "in-progress", code: "MISSING_BASELINE" });
    expect(result).not.toHaveProperty("verification");
  }
  expect(runner).not.toHaveBeenCalled();
});

describe("deferred stories", () => {
  function setup() {
    const { fs, initialize } = fixture();
    initialize();
    const prd = addRecord(fs, "/repo", { type: "prd", title: "Product" });
    const output: string[] = [];
    const errors: string[] = [];
    const run = (argv: string[]) => runCli(argv, {
      fs, cwd: "/repo", runner: () => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 1 }), output: (value) => output.push(value), error: (value) => errors.push(value),
    });
    return { fs, prd, run, output, errors, last: () => JSON.parse(output.at(-1)!) };
  }

  it("creates a deferred story, filters it, excludes it from active counts and claims, and resumes it", () => {
    const { fs, prd, run, output, last, errors } = setup();
    expect(run(["work", "add", "--title", "Later", "--parent", prd.id, "--status", "deferred", "--reason", "Later", "--section", "outcome=Keep this idea", "--json"])).toBe(0);
    const id = last().id;
    expect(last().status).toBe("deferred");
    expect(findRecord(fs, "/repo", id).metadata.deferred_reason).toBe("Later");
    const original = fs.readFileSync(findRecord(fs, "/repo", id).file, "utf8");
    expect(run(["status", "--json"])).toBe(0);
    expect(last().activeStories).toBe(0);
    expect(run(["work", "list", "--status", "deferred"])).toBe(0);
    expect(output.at(-1)).toContain(id);
    expect(run(["task", "claim", "next", "--json"])).toBe(2);
    expect(last().code).toBe("NO_READY_TASKS");
    expect(last().message).toContain("deferred");
    expect(run(["task", "claim", id, "--json"])).toBe(2);
    expect(last().code).toBe("TASK_NOT_READY");
    expect(run(["task", "resume", id, "--json"])).toBe(0);
    expect(last()).toEqual({ id, status: "pending" });
    expect(fs.readFileSync(findRecord(fs, "/repo", id).file, "utf8")).toBe(original.replace("status: deferred", "status: pending").replace("deferred_reason: Later\n", ""));
    expect(run(["task", "claim", "next", "--json"])).toBe(0);
    expect(last().task.id).toBe(id);
    expect(errors).toEqual([]);
  });

  it("defers existing work and releases an explicitly deferred active task without resolving dependencies", () => {
    const { fs, prd, run, last } = setup();
    const first = addRecord(fs, "/repo", { type: "story", title: "First", parent: prd.id });
    const dependent = addRecord(fs, "/repo", { type: "story", title: "Dependent", parent: prd.id, dependsOn: [first.id] });
    expect(run(["task", "defer", first.id, "--reason", "Later", "--json"])).toBe(0);
    expect(last()).toEqual({ id: first.id, status: "deferred", deferred_reason: "Later" });
    expect(run(["task", "claim", "next", "--json"])).toBe(2);
    expect(last().code).toBe("ALL_BLOCKED");
    expect(run(["task", "resume", first.id])).toBe(0);
    expect(run(["task", "claim", first.id])).toBe(0);
    expect(run(["task", "defer", first.id, "--reason", "Later"])).toBe(0);
    expect(run(["task", "claim", dependent.id, "--json"])).toBe(2);
    expect(last().code).toBe("TASK_BLOCKED");
    expect(findRecord(fs, "/repo", first.id).status).toBe("deferred");
  });

  it("preserves the default and rejects invalid initial statuses and transitions", () => {
    const { fs, prd, run, last, errors } = setup();
    const create = ["work", "add", "--title", "Default", "--parent", prd.id];
    for (const invalid of ["implemented", "in-progress", "deffered", ""]) {
      expect(run([...create, "--status", invalid])).toBe(1);
    }
    expect(run([...create, "--status"])).toBe(1);
    expect(run([...create, "--json"])).toBe(0);
    const id = last().id;
    expect(id).toBe("STORY-0001");
    expect(last().status).toBe("pending");
    expect(run(["task", "resume", id])).toBe(1);
    expect(run(["task", "defer", id])).toBe(1);
    expect(run(["task", "defer", id, "--reason", " "])).toBe(1);
    expect(run([...create, "--status", "deferred"])).toBe(1);
    expect(run([...create, "--reason", "Invalid"])).toBe(1);
    expect(run(["task", "defer", "STORY-9999"])).toBe(1);
    expect(run(["task", "defer", "next"])).toBe(1);
    expect(run(["task", "defer", "--id", id])).toBe(1);
    expect(run(["task", "claim", id])).toBe(0);
    expect(run(["task", "complete", id])).toBe(0);
    expect(run(["task", "defer", id, "--reason", "Later"])).toBe(1);
    expect(findRecord(fs, "/repo", id).status).toBe("implemented");
    expect(errors.at(-1)).toContain("Cannot defer");
  });

  it.each(["ready", "proposed"] as const)("supports creating and deferring %s stories", (status) => {
    const { prd, run, last } = setup();
    expect(run(["work", "add", "--title", "Idea", "--parent", prd.id, "--status", status, "--json"])).toBe(0);
    const id = last().id;
    expect(last().status).toBe(status);
    expect(run(["task", "defer", id, "--reason", "Later", "--json"])).toBe(0);
    expect(last().status).toBe("deferred");
    expect(run(["task", "defer", id, "--reason", "Later"])).toBe(1);
    expect(run(["task", "resume", id])).toBe(0);
  });
});

describe("explicit task blockers", () => {
  function setupBlockers() {
    const { fs, initialize } = fixture();
    initialize();
    const prd = addRecord(fs, "/repo", { type: "prd", title: "Product" });
    const prerequisite = addRecord(fs, "/repo", { type: "story", title: "Dependency", parent: prd.id });
    const story = addRecord(fs, "/repo", { type: "story", title: "Blocked story", parent: prd.id, dependsOn: [prerequisite.id] });
    const output: string[] = [];
    const errors: string[] = [];
    const run = (...argv: string[]) => runCli(argv, {
      fs, cwd: "/repo", runner: () => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 1 }), output: (value) => output.push(value), error: (value) => errors.push(value),
    });
    const json = () => JSON.parse(output.at(-1)!);
    return { fs, story, prerequisite, run, json, output, errors };
  }

  it("persists and updates reasons, reports dependencies, and clears only the explicit blocker", () => {
    const { fs, story, prerequisite, run, json, output } = setupBlockers();
    const reason = "Awaiting: \"schema\" # approval";
    expect(run("task", "block", story.id, "--reason", reason, "--json")).toBe(0);
    expect(json()).toEqual({ id: story.id, blocked: true, blocked_reason: reason });
    const blocked = findRecord(fs, "/repo", story.id);
    expect(blocked.metadata).toMatchObject({ blocked: true, blocked_reason: reason, status: "pending", depends_on: [prerequisite.id] });
    expect(blocked.body).toBe(story.body);
    expect(run("work", "blockers", story.id, "--json")).toBe(0);
    expect(json()).toEqual({ [story.id]: [reason, `Waiting for ${prerequisite.id} [pending]`] });
    expect(run("task", "claim", story.id, "--json")).toBe(2);
    expect(json().blocked[0].reasons[0]).toBe(reason);
    expect(run("task", "block", story.id, "--reason", "  New reason  ")).toBe(0);
    expect(output.at(-1)).toContain("New reason");
    expect(run("work", "blockers", story.id)).toBe(0);
    expect(output.at(-1)).toContain("New reason");
    expect(run("docs", "lint", "--json")).toBe(0);
    expect(run("task", "unblock", story.id, "--json")).toBe(0);
    expect(json()).toEqual({ id: story.id, blocked: false });
    const unblocked = findRecord(fs, "/repo", story.id);
    expect(unblocked.metadata).not.toHaveProperty("blocked");
    expect(unblocked.metadata).not.toHaveProperty("blocked_reason");
    expect(unblocked.metadata.depends_on).toEqual([prerequisite.id]);
    expect(unblocked.body).toBe(story.body);
    expect(run("task", "claim", story.id, "--json")).toBe(2);
    expect(json().blocked[0].reasons).toEqual([`Waiting for ${prerequisite.id} [pending]`]);
    expect(run("task", "unblock", story.id)).toBe(0);
    expect(run("task", "claim", prerequisite.id)).toBe(0);
    expect(run("task", "complete", prerequisite.id)).toBe(0);
    expect(run("task", "claim", story.id)).toBe(0);
  });

  it("rejects missing and whitespace-only reasons without modifying the story", () => {
    const { fs, story, run, errors } = setupBlockers();
    const before = fs.readFileSync(story.file, "utf8");
    for (const args of [[], ["--reason"], ["--reason", ""], ["--reason", "   "]]) {
      expect(run("task", "block", story.id, ...args)).toBe(1);
      expect(errors.at(-1)).toContain("--reason");
    }
    expect(run("task", "block", "STORY-9999", "--reason", "External")).toBe(1);
    expect(run("task", "unblock", "STORY-9999")).toBe(1);
    expect(fs.readFileSync(story.file, "utf8")).toBe(before);
  });

  it("fails closed for legacy blockers and lints missing or invalid reasons", () => {
    const { fs, story, prerequisite, run, json, output } = setupBlockers();
    expect(run("task", "claim", prerequisite.id)).toBe(0);
    expect(run("task", "complete", prerequisite.id)).toBe(0);
    const raw = fs.readFileSync(story.file, "utf8");
    for (const extra of ["", "blocked_reason: 123\n", 'blocked_reason: "   "\n']) {
      fs.writeFileSync(story.file, raw.replace("status: pending\n", "status: pending\nblocked: true\n" + extra));
      expect(run("docs", "lint")).toBe(1);
      expect(output.at(-1)).toContain("blocked_reason");
      expect(run("task", "claim", "next", "--json")).toBe(2);
      expect(json().blocked).toEqual([{ id: story.id, reasons: ["Explicitly blocked (no reason provided)"] }]);
    }
    expect(run("task", "block", story.id, "--reason", "External approval")).toBe(0);
    expect(run("task", "claim", "next", "--json")).toBe(2);
    expect(json().blocked).toEqual([{ id: story.id, reasons: ["External approval"] }]);
    expect(run("docs", "lint")).toBe(0);
    expect(run("task", "unblock", story.id)).toBe(0);
    expect(run("task", "claim", "next")).toBe(0);
    expect(run("task", "block", story.id, "--reason", "Too late")).toBe(1);
    expect(run("task", "complete", story.id)).toBe(0);
    expect(run("task", "block", story.id, "--reason", "Too late")).toBe(1);
  });

  it("preserves explicit reasons when deferring and resuming a blocked story", () => {
    const { fs, story, prerequisite, run, json } = setupBlockers();
    expect(run("task", "claim", prerequisite.id)).toBe(0);
    expect(run("task", "complete", prerequisite.id)).toBe(0);
    expect(run("task", "block", story.id, "--reason", "External approval")).toBe(0);
    expect(run("task", "defer", story.id, "--reason", "Later")).toBe(0);
    expect(findRecord(fs, "/repo", story.id).metadata).toMatchObject({
      status: "deferred", blocked: true, blocked_reason: "External approval", deferred_reason: "Later",
    });
    expect(run("task", "resume", story.id)).toBe(0);
    expect(findRecord(fs, "/repo", story.id).metadata).not.toHaveProperty("deferred_reason");
    expect(run("task", "claim", "next", "--json")).toBe(2);
    expect(json().blocked).toEqual([{ id: story.id, reasons: ["External approval"] }]);
    expect(run("task", "unblock", story.id)).toBe(0);
    expect(run("task", "claim", "next")).toBe(0);
  });

  it("uses the shared record lock for blocker edits", () => {
    const { fs, story, run, errors } = setupBlockers();
    const before = fs.readFileSync(story.file, "utf8");
    fs.mkdirSync("/repo/.agentctl/runtime/task.lock", { recursive: true });
    expect(run("task", "block", story.id, "--reason", "External")).toBe(1);
    expect(errors.at(-1)).toContain("locked by another process");
    expect(run("task", "unblock", story.id)).toBe(1);
    expect(fs.readFileSync(story.file, "utf8")).toBe(before);
  });
});

describe("numeric story IDs", () => {
  it("normalizes story-specific commands and note targets without changing canonical outputs", () => {
    const { fs, initialize } = fixture();
    initialize();
    const prd = addRecord(fs, "/repo", { type: "prd", title: "Product" });
    const story = addRecord(fs, "/repo", { type: "story", title: "Story", parent: prd.id });
    const output: string[] = [];
    const errors: string[] = [];
    const run = (...argv: string[]) => runCli(argv, {
      fs, cwd: "/repo", runner: () => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 1 }), output: (value) => output.push(value), error: (value) => errors.push(value),
    });
    const json = () => JSON.parse(output.at(-1)!);
    expect(run("task", "block", "1", "--reason", "Approval", "--json")).toBe(0);
    expect(json().id).toBe(story.id);
    expect(run("task", "unblock", "0001", "--json")).toBe(0);
    expect(json().id).toBe(story.id);
    expect(run("task", "defer", "1", "--reason", "Later", "--json")).toBe(0);
    expect(json()).toEqual({ id: story.id, status: "deferred", deferred_reason: "Later" });
    expect(run("task", "resume", "1", "--json")).toBe(0);
    expect(json()).toEqual({ id: story.id, status: "pending" });
    expect(run("task", "1", "notes", "add", "Numeric note", "--json")).toBe(0);
    expect(run("task", "01", "notes", "list", "--json")).toBe(0);
    expect(json()).toMatchObject({ taskId: story.id, notes: [{ id: "N001", text: "Numeric note" }] });
    expect(run("task", "1", "notes", "remove", "N001")).toBe(0);
    expect(run("task", "claim", "9999", "--json")).toBe(2);
    expect(json().code).toBe("UNKNOWN_TASK");
    expect(run("task", "claim", "1.5", "--json")).toBe(2);
    expect(json().code).toBe("INVALID_TASK_ID");
    expect(run("task", "claim", "1", "--json")).toBe(0);
    expect(json().task.id).toBe(story.id);
    expect(run("task", "getcontext", "1", "--json")).toBe(0);
    expect(json().id).toBe(story.id);
    expect(run("task", "complete", "1", "--json")).toBe(0);
    expect(json()).toMatchObject({ ok: true, id: story.id, status: "implemented", verification: { passed: true } });
    expect(errors).toEqual([]);
  });
});

describe("task context output modes", () => {
  it("returns exactly one representation and preserves the rendered prompt", () => {
    const { fs, initialize } = fixture();
    initialize();
    const prd = addRecord(fs, "/repo", { type: "prd", title: "Product", sections: new Map([["problem", "Unique parent requirement."]]) });
    const story = addRecord(fs, "/repo", { type: "story", title: "Story", parent: prd.id, sections: new Map([["outcome", "Unique story outcome."]]) });
    const output: string[] = [];
    const errors: string[] = [];
    const run = (...argv: string[]) => runCli(argv, {
      fs, cwd: "/repo", runner: () => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 1 }), output: (value) => output.push(value), error: (value) => errors.push(value),
    });
    expect(run("task", "claim", "1")).toBe(0);
    expect(run("task", "getcontext")).toBe(0);
    const prompt = output.at(-1)!;
    expect(prompt).toContain("Unique parent requirement.");
    expect(prompt).toContain("Unique story outcome.");
    expect(prompt).toContain("## Handoff");
    expect(run("task", "getcontext", "1", "--json")).toBe(0);
    const promptJson = output.at(-1)!;
    expect(JSON.parse(promptJson)).toEqual({ id: story.id, prompt });
    expect(promptJson.split("Unique story outcome.")).toHaveLength(2);
    expect(run("task", "getcontext", "--structured", "1", "--json")).toBe(0);
    const structuredJson = output.at(-1)!;
    const structured = JSON.parse(structuredJson);
    expect(Object.keys(structured).sort()).toEqual(["project", "references", "related", "task"]);
    expect(structured.task).toMatchObject({ id: story.id, status: "in-progress" });
    expect(structured.project).toEqual(expect.arrayContaining([expect.objectContaining({ path: ".agentctl/checks.yaml" })]));
    expect(structured.related).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: story.id, content: expect.stringContaining("Unique story outcome.") }),
      expect.objectContaining({ id: prd.id, content: expect.stringContaining("Unique parent requirement.") }),
    ]));
    expect(structuredJson.split("Unique story outcome.")).toHaveLength(2);
    expect(structuredJson).not.toContain("# Assignment:");
    expect(errors).toEqual([]);
    const count = output.length;
    for (const flags of [["--structured"], ["--json", "--structured=false"], ["--json=false"], ["--json", "--bogus"]]) {
      expect(run("task", "getcontext", ...flags)).toBe(1);
    }
    expect(output).toHaveLength(count);
    expect(findRecord(fs, "/repo", story.id).status).toBe("in-progress");
    fs.writeFileSync("/repo/.agentctl/project.yaml", "schemaVersion: 1\ncontext:\n  include: [docs/missing.md]\n");
    for (const flags of [[], ["--json"], ["--json", "--structured"]]) {
      expect(run("task", "getcontext", ...flags)).toBe(1);
      expect(errors.at(-1)).toContain("Required context document is missing");
    }
    expect(output).toHaveLength(count);
    expect(findRecord(fs, "/repo", story.id).status).toBe("in-progress");
  });
});
