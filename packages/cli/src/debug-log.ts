import { join } from "node:path";
import { replaceContinuityFile } from "./continuity-store.js";
import { withRecordLock, type FileSystem } from "./fs.js";

const maxBytes = 256 * 1024;

/** Opt-in diagnostics contain only command names, timing and exit codes. */
export function writeDebugLog(fs: FileSystem, root: string, command: string, code: number, started: number): void {
  if (process.env.AGENTCTL_DEBUG !== "1") return;
  try {
    withRecordLock(fs, root, () => {
      const dir = join(root, ".agentctl", "runtime", "logs");
      const file = join(dir, "agentctl.log");
      const backup = file + ".1";
      for (const path of [dir, file, backup]) {
        if (fs.existsSync(path) && (path === dir ? !fs.lstatSync(path).isDirectory() : !fs.lstatSync(path).isFile())) {
          throw new Error("Expected a regular diagnostic path.");
        }
      }
      const previous = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
      const line = JSON.stringify({ at: new Date().toISOString(), command, exit_code: code, duration_ms: Date.now() - started }) + "\n";
      if (Buffer.byteLength(previous + line) > maxBytes) {
        replaceContinuityFile(fs, backup, previous);
        replaceContinuityFile(fs, file, line);
      } else replaceContinuityFile(fs, file, previous + line);
    });
  } catch {
    // Debug logging must not affect a project's commands or receipts.
  }
}
