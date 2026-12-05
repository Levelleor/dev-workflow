import { describe, expect, it, vi } from "vitest";
import { fixture } from "./fixtures.js";
import { runCli } from "../src/cli.js";
import { listGates } from "../src/verify.js";

describe("verification CLI", () => {
  it("registers a shell command with flags, lists gates and runs one gate", () => {
    const { fs, initialize } = fixture();
    initialize();
    const output: string[] = [];
    const errors: string[] = [];
    const runner = vi.fn(() => ({ exitCode: 0, stdout: "one passed", stderr: "", durationMs: 10 }));
    const run = (argv: string[]) => runCli(argv, {
      fs, cwd: "/repo", runner,
      output: (v) => output.push(v), error: (v) => errors.push(v),
    });
    expect(run(["--json", "verify", "add", "browser", "--timeout", "600", "--",
      "npx", "playwright", "test", "--headed", "-h", "--help"])).toBe(0);
    expect(JSON.parse(output.at(-1)!)).toEqual({
      name: "browser", command: "npx playwright test --headed -h --help", timeoutSeconds: 600,
    });
    expect(run(["verify", "list", "--json"])).toBe(0);
    const listed = JSON.parse(output.at(-1)!);
    expect(listed.map((g: { name: string }) => g.name)).toEqual(["browser", "scaffold"]);
    expect(listed.every((gate: Record<string, unknown>) => !Object.hasOwn(gate, "required"))).toBe(true);
    expect(run(["verify", "browser", "--json"])).toBe(0);
    const result = JSON.parse(output.at(-1)!);
    expect(result).toEqual({ selection: "browser", passed: true, checks: [{ name: "browser", passed: true }] });
    expect(run(["verify", "--verbose", "browser", "--json"])).toBe(0);
    expect(JSON.parse(output.at(-1)!)).toEqual({
      selection: "browser", passed: true,
      checks: [{ name: "browser", command: "npx playwright test --headed -h --help", timeoutSeconds: 600,
        passed: true, stdout: "one passed", stderr: "", exitCode: 0, durationMs: 10, timedOut: false }],
    });
    expect(runner).toHaveBeenCalledTimes(2);
    expect(runner).toHaveBeenCalledWith("npx playwright test --headed -h --help", "/repo", 600000);
    expect(errors).toEqual([]);
  });

  it("runs all gates and emits clean JSON on failure", () => {
    const { fs, initialize } = fixture();
    initialize();
    const output: string[] = [];
    const runner = vi.fn(() => ({
      exitCode: 2, stdout: "test output", stderr: "test failed", durationMs: 22,
    }));
    const code = runCli(["verify", "--json"], {
      fs, cwd: "/repo", runner, output: (v) => output.push(v),
    });
    expect(code).toBe(1);
    expect(output).toHaveLength(1);
    expect(JSON.parse(output[0])).toMatchObject({
      selection: "all", passed: false,
      checks: [{ name: "scaffold", exitCode: 2, stderr: "test failed" }],
    });
  });

  it("keeps ordered object receipts, preserves failures and suppresses successful output", () => {
    const { fs, initialize } = fixture();
    initialize();
    fs.writeFileSync("/repo/.agentctl/checks.yaml", [
      "checks:", "  build:", "    command: build", "  lint:", "    command: lint",
      "  test:", "    command: test", "profiles:", "  repeat: [lint, build, lint, test]", "",
    ].join("\n"));
    const output: string[] = [];
    const errors: string[] = [];
    const runner = vi.fn((command: string) => command === "test"
      ? { exitCode: null, stdout: "test stdout", stderr: "timeout", durationMs: 120000, timedOut: true }
      : { exitCode: 0, stdout: "success log", stderr: "success warning", durationMs: 10, timedOut: false });
    const run = (...argv: string[]) => {
      output.length = 0;
      return runCli(argv, { fs, cwd: "/repo", runner, output: (v) => output.push(v), error: (v) => errors.push(v) });
    };
    const failure = { name: "test", command: "test", timeoutSeconds: 120, passed: false,
      exitCode: null, stdout: "test stdout", stderr: "timeout", durationMs: 120000, timedOut: true };
    expect(run("verify", "--json")).toBe(1);
    const summary = JSON.parse(output[0]);
    expect(summary).toEqual({ selection: "all", passed: false, checks: [
      { name: "build", passed: true }, { name: "lint", passed: true }, failure,
    ] });
    expect(run("verify", "--verbose", "--json")).toBe(1);
    expect(JSON.parse(output[0])).toEqual({ selection: "all", passed: false, checks: [
      ...["build", "lint"].map((name) => ({ name, command: name, timeoutSeconds: 120, passed: true,
        exitCode: 0, stdout: "success log", stderr: "success warning", durationMs: 10, timedOut: false })),
      failure,
    ] });
    expect(run("verify")).toBe(1);
    expect(output).toEqual(["[PASS] build", "[PASS] lint", "[FAIL] test (120000ms) [TIMEOUT]", "test stdout", "timeout"]);
    expect(run("verify", "--verbose")).toBe(1);
    expect(output).toEqual(["[PASS] build (10ms)", "success log", "success warning",
      "[PASS] lint (10ms)", "success log", "success warning",
      "[FAIL] test (120000ms) [TIMEOUT]", "test stdout", "timeout"]);
    expect(run("verify", "--profile", "repeat", "--json")).toBe(1);
    expect(JSON.parse(output[0])).toEqual({ selection: "profile:repeat", passed: false, checks: [
      { name: "lint", passed: true }, { name: "build", passed: true }, { name: "lint", passed: true }, failure,
    ] });
    expect(runner.mock.calls.map(([command]) => command)).toEqual([
      ...Array.from({ length: 4 }, () => ["build", "lint", "test"]).flat(), "lint", "build", "lint", "test",
    ]);
    expect(errors).toEqual([]);
  });

  it("rejects invalid execution flags before running gates or changing gate definitions", () => {
    const { fs, initialize } = fixture();
    initialize();
    const runner = vi.fn(() => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 1 }));
    for (const argv of [
      ["verify", "--verbose=false"], ["verify", "--verbose=true"], ["verify", "--verbose", "false", "scaffold"],
      ["verify", "--profile"], ["verify", "--profile="], ["verify", "--skip-verification"],
      ["verify", "list", "--verbose"], ["verify", "add", "extra", "--verbose", "--", "echo", "ok"],
    ]) {
      const output: string[] = [];
      expect(runCli(argv, { fs, cwd: "/repo", runner, output: (v) => output.push(v), error: () => {} })).toBe(1);
      expect(output).toEqual([]);
    }
    expect(runner).not.toHaveBeenCalled();
    expect(listGates(fs, "/repo")).toHaveLength(1);
  });

  it("keeps legacy profile usage, disallows replacements and requires -- delimiter", () => {
    const { fs, initialize } = fixture();
    initialize();
    const errors: string[] = [];
    const run = (argv: string[]) => runCli(argv, {
      fs, cwd: "/repo", runner: () => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 0 }),
      error: (v) => errors.push(v), output: () => {},
    });
    expect(run(["verify", "--profile", "scaffold"])).toBe(0);
    expect(run(["verify", "add", "scaffold", "--", "echo", "skip"])).toBe(1);
    expect(errors.at(-1)).toContain("already exists");
    expect(run(["verify", "add", "browser", "npx", "playwright", "test"])).toBe(1);
    expect(errors.at(-1)).toContain("Usage");
    expect(listGates(fs, "/repo")).toHaveLength(1);
  });

  it("preserves an argument containing whitespace", () => {
    const { fs, initialize } = fixture();
    initialize();
    const output: string[] = [];
    expect(runCli(["verify", "add", "special", "--", "node", "-e", "console.log('hello world')"], {
      fs, cwd: "/repo", output: (v) => output.push(v),
    })).toBe(0);
    const cmd = listGates(fs, "/repo").find((gate) => gate.name === "special")!.command;
    expect(cmd).toContain("hello world");
    expect(cmd).toContain("node -e ");
  });
});
