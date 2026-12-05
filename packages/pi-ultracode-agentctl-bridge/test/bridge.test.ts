import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import bridge, { allowedArguments, createAgentctlCapabilities, type Executor } from "../src/bridge.js";

const CWD = process.cwd();
const CONTEXT = { cwd: CWD, signal: new AbortController().signal };

describe("restricted pi-ultracode-agentctl-bridge", () => {
  it("maps only fixed, validated agentctl operations", () => {
    expect(allowedArguments("write", { op: "claim" })).toEqual(["task", "claim", "next", "--json"]);
    expect(allowedArguments("write", { op: "claim", id: "STORY-0002" })).toEqual(["task", "claim", "STORY-0002", "--json"]);
    expect(allowedArguments("write", { op: "complete", id: "STORY-0002" })).toEqual(["task", "complete", "STORY-0002", "--json"]);
    expect(allowedArguments("write", { op: "note-add", id: "STORY-0002", text: "Fix timeout" })).toEqual([
      "task", "STORY-0002", "notes", "add", "Fix timeout", "--json",
    ]);
    expect(allowedArguments("read", { op: "context", id: "STORY-0002" })).toEqual(["task", "getcontext", "STORY-0002", "--json"]);
    expect(allowedArguments("read", { op: "models" })).toEqual(["config", "show", "--json"]);
    expect(() => allowedArguments("read", { op: "snapshot" })).toThrow();
    expect(allowedArguments("read", { op: "list" })).toEqual(["work", "list", "--json"]);
    expect(allowedArguments("verify", {})).toEqual(["verify", "--json"]);
    expect(allowedArguments("verify", { gate: "unit" })).toEqual(["verify", "unit", "--json"]);
  });

  it("accepts only boolean verbose for verification and completion", async () => {
    expect(allowedArguments("verify", { gate: "unit", verbose: true })).toEqual(["verify", "unit", "--verbose", "--json"]);
    expect(allowedArguments("verify", { verbose: false })).toEqual(["verify", "--json"]);
    expect(allowedArguments("write", { op: "complete", id: "STORY-0002", verbose: true }))
      .toEqual(["task", "complete", "STORY-0002", "--verbose", "--json"]);
    expect(allowedArguments("write", { op: "complete", id: "STORY-0002", verbose: false }))
      .toEqual(["task", "complete", "STORY-0002", "--json"]);
    for (const verbose of [null, "true", 1, [], {}]) {
      expect(() => allowedArguments("verify", { verbose })).toThrow();
      expect(() => allowedArguments("write", { op: "complete", id: "STORY-0002", verbose })).toThrow();
    }
    expect(() => allowedArguments("write", { op: "claim", verbose: true })).toThrow();
    expect(() => allowedArguments("write", { op: "note-add", text: "note", verbose: false })).toThrow();
    expect(() => allowedArguments("read", { op: "list", verbose: true })).toThrow();
    const value = { selection: "all", passed: true, checks: [{ name: "unit", passed: true }] };
    const executor = vi.fn<Executor>(async () => ({ exitCode: 0, stdout: JSON.stringify(value), stderr: "" }));
    const capabilities = createAgentctlCapabilities(executor);
    expect(await capabilities[2].execute({}, CONTEXT)).toEqual({ exitCode: 0, value });
    expect(executor).toHaveBeenCalledWith(["verify", "--json"], CWD, CONTEXT.signal, 600000);
    await capabilities[2].execute({ verbose: true }, CONTEXT);
    expect(executor).toHaveBeenLastCalledWith(["verify", "--verbose", "--json"], CWD, CONTEXT.signal, 600000);
    await capabilities[1].execute({ op: "complete", id: "STORY-0002", verbose: true }, CONTEXT);
    expect(executor).toHaveBeenLastCalledWith(["task", "complete", "STORY-0002", "--verbose", "--json"], CWD, CONTEXT.signal, 600000);
  });

  it("returns role models and retry settings in one config read", async () => {
    const expected = {
      models: {
        roles: { worker: { model: "anthropic/claude-sonnet-4", thinking: "high" } },
        repairRetries: 1, reviewRetries: 2,
      },
    };
    const executor = vi.fn<Executor>(async () => ({
      exitCode: 0, stdout: JSON.stringify(expected), stderr: "",
    }));
    const capability = createAgentctlCapabilities(executor)[0];
    const response = await capability.execute({ op: "models" }, CONTEXT);
    expect(executor).toHaveBeenCalledTimes(1);
    expect(executor).toHaveBeenCalledWith(
      ["config", "show", "--json"], CWD, CONTEXT.signal, 30000,
    );
    expect(response).toEqual({ exitCode: 0, value: expected });
  });

  it("rejects arbitrary executables, arguments, traversal and unknown operations", () => {
    for (const input of [
      { op: "shell", command: "rm -rf /" },
      { op: "claim", id: "../../evil" },
      { op: "claim", id: "STORY-0001", flag: "--help" },
      { op: "complete", id: "next" },
      { op: "note-remove", noteId: "N001; echo bad" },
    ]) expect(() => allowedArguments("write", input)).toThrow();
    expect(() => allowedArguments("read", { op: "ls" })).toThrow();
    expect(() => allowedArguments("read", { op: "context", id: "../../outside" })).toThrow();
    expect(() => allowedArguments("verify", { gate: "all; whoami" })).toThrow();
    expect(() => allowedArguments("verify", { command: "sh" })).toThrow();
  });

  it("registers exactly three namespaced host capabilities synchronously", () => {
    const received: Array<{ name: string; effect: string }> = [];
    let callback: ((collector: { register: (value: never) => void }) => void) | undefined;
    bridge({ events: { on(name, handler) {
      expect(name).toBe("ultracode:host-capabilities:collect");
      callback = handler as typeof callback;
    } } });
    expect(callback).toBeDefined();
    callback!({ register: (value: never) => received.push(value) });
    expect(received).toEqual([
      { name: "agentctl.read", effect: "read" },
      { name: "agentctl.write", effect: "write" },
      { name: "agentctl.verify", effect: "write" },
    ].map(({ name, effect }) => expect.objectContaining({ name, effect })));
  });

  it("forwards the stable list envelope without changing the result shape", async () => {
    const value = { results: [{ id: "STORY-0001", title: "Story", status: "pending" }] };
    const executor = vi.fn<Executor>(async () => ({ exitCode: 0, stdout: JSON.stringify(value), stderr: "" }));
    const capability = createAgentctlCapabilities(executor)[0];
    expect(await capability.execute({ op: "list" }, CONTEXT)).toEqual({ exitCode: 0, value });
    expect(executor).toHaveBeenCalledWith(["work", "list", "--json"], CWD, CONTEXT.signal, 30000);
  });

  it("preserves valid verification failures as structured results, not exceptions", async () => {
    const executor: Executor = vi.fn(async (argv) => ({
      exitCode: argv[0] === "verify" ? 1 : 0,
      stdout: JSON.stringify({ passed: false, checks: [{ name: "unit", exitCode: 1 }] }),
      stderr: "unit failed",
    }));
    const capabilities = createAgentctlCapabilities(executor);
    const value = await capabilities[2].execute({}, CONTEXT);
    expect(value).toMatchObject({ exitCode: 1, value: { passed: false } });
  });

  it("rejects malformed child output and arbitrary non-verification failures", async () => {
    for (const [exitCode, stdout] of [[0, "bad json"], [7, "{}"]] as const) {
      const capability = createAgentctlCapabilities(async () => ({ exitCode, stdout, stderr: "error" }))[0];
      await expect(capability.execute({ op: "list" }, CONTEXT)).rejects.toThrow();
    }
  });

  it("passes a bounded validated project cwd and never accepts it from input", async () => {
    const home = mkdtempSync(join(tmpdir(), "agentctl-bridge-"));
    try {
      const executor = vi.fn<Executor>(async () => ({ exitCode: 0, stdout: "{}", stderr: "" }));
      const capability = createAgentctlCapabilities(executor)[0];
      await capability.execute({ op: "list" }, { cwd: home, signal: CONTEXT.signal });
      expect(executor).toHaveBeenCalledWith(["work", "list", "--json"], home, CONTEXT.signal, 30000);
      await expect(capability.execute({ op: "list", cwd: "/" }, CONTEXT)).rejects.toThrow();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

it("returns a rejected verified completion and gives it the verification execution budget", async () => {
  const result = { ok: false, code: "VERIFICATION_FAILED", status: "in-progress" };
  const executor = vi.fn<Executor>(async () => ({ exitCode: 1, stdout: JSON.stringify(result), stderr: "" }));
  const capability = createAgentctlCapabilities(executor)[1];
  expect(await capability.execute({ op: "complete", id: "STORY-0001" }, CONTEXT))
    .toEqual({ exitCode: 1, value: result });
  expect(executor).toHaveBeenCalledWith(["task", "complete", "STORY-0001", "--json"], CWD, CONTEXT.signal, 600000);
});
