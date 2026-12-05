import type { Flags } from "./cli-arguments.js";
import type { CheckReceipt, VerifyResult } from "./verify.js";

type CheckSummary = Pick<CheckReceipt, "name" | "passed">;
type DetailedCheck = CheckReceipt & { timedOut: boolean };
export type VerificationOutput = Omit<VerifyResult, "checks"> & {
  checks: (CheckSummary | DetailedCheck)[];
};

/** Presentation flags never influence which gates run or how they are evaluated. */
export function verificationVerbose(flags: Flags): boolean {
  if (Object.hasOwn(flags, "verbose") && flags.verbose !== true) {
    throw new Error("--verbose does not take a value.");
  }
  if (Object.hasOwn(flags, "json") && flags.json !== true) {
    throw new Error("--json does not take a value.");
  }
  return flags.verbose === true;
}

/** Keep the engine's full receipts intact; project only at the CLI boundary. */
export function formatVerification(result: VerifyResult, verbose = false): VerificationOutput {
  return {
    selection: result.selection,
    passed: result.passed,
    checks: result.checks.map((check) => check.passed && !verbose
      ? { name: check.name, passed: check.passed }
      : { ...check, timedOut: check.timedOut ?? false }),
  };
}

export function renderVerification(
  result: VerifyResult, output: (line: string) => void, verbose = false,
): void {
  for (const check of formatVerification(result, verbose).checks) {
    const label = `[${check.passed ? "PASS" : "FAIL"}] ${check.name}`;
    if ("durationMs" in check) {
      output(`${label} (${check.durationMs}ms)${check.timedOut ? " [TIMEOUT]" : ""}`);
      if (check.stdout) output(check.stdout);
      if (check.stderr) output(check.stderr);
    } else output(label);
  }
}
