import { activeStoryId, historicalVerification, observeActivity, workspaceInfo } from "./continuity.js";
import { flag } from "./cli-arguments.js";
import type { CommandDefinition } from "./cli-command.js";
import { addGate, listGates, verify } from "./verify.js";
import { formatVerification, renderVerification, verificationVerbose } from "./verification-output.js";

export const verifyCommand: CommandDefinition = {
  name: "verify",
  summary: "Run, list, or register verification gates.",
  syntax: "[GATE | --profile NAME] [--verbose] [--json]",
  details: [
    "Omit GATE to run all registered gates in name order.",
    "Use --profile NAME to run a configured profile. Missing and empty profiles fail.",
    "Exit status is 0 when all selected checks pass and 1 on failure.",
    "Passing gates report name and status only; use --verbose for full receipts.",
  ].join("\n"),
  run({ args, flags, fs, root, runner, json, emit, output, usage, warn }) {
    const [gate] = args;
    const unknown = Object.keys(flags).find((name) => !["json", "verbose", "profile"].includes(name));
    if (unknown) throw new Error(`Unknown option: --${unknown}`);
    const verbose = verificationVerbose(flags);
    const profile = flag(flags, "profile");
    if (Object.hasOwn(flags, "profile") && !profile?.trim()) throw new Error("--profile requires a name.");
    if (args.length > 1 || (gate && profile)) throw new Error(`Usage: ${usage}`);
    const story = activeStoryId(fs, root);
    const workspace = workspaceInfo(fs, root);
    const result = verify(fs, root, profile ?? gate ?? "all", runner, profile ? "profile" : "gate");
    observeActivity(fs, root, { type: "verification.completed", ...(story ? { story } : {}), verification: historicalVerification(result, workspace) }, warn);
    if (json) emit(formatVerification(result, verbose));
    else renderVerification(result, output, verbose);
    return result.passed ? 0 : 1;
  },
  children: [
    {
      name: "list",
      summary: "List registered gates, commands, and timeouts.",
      syntax: "[--json]",
      run({ args, flags, fs, root, json, emit, usage }) {
        if (Object.hasOwn(flags, "verbose")) throw new Error("--verbose is only supported when running verification.");
        if (args.length) throw new Error(`Usage: ${usage}`);
        const gates = listGates(fs, root);
        emit(json ? gates : gates.map((gate) =>
          `${gate.name}: ${gate.command} (${gate.timeoutSeconds}s)`).join("\n") || "No gates registered.");
        return 0;
      },
    },
    {
      name: "add",
      summary: "Register a shell command as a new verification gate.",
      syntax: "<GATE> [--timeout SECONDS] [--json] -- COMMAND [args...]",
      details: [
        "Use -- before the command to preserve its arguments and options.",
        "The timeout defaults to 120 seconds. Existing gates cannot be overwritten.",
        "",
        "Example: agentctl verify add docs --timeout 120 -- npm run lint:docs",
      ].join("\n"),
      forwardsArguments: true,
      run({ args, forwardedArgs, flags, fs, root, json, emit, usage, warn }) {
        if (Object.hasOwn(flags, "verbose")) throw new Error("--verbose is only supported when running verification.");
        if (args.length !== 1 || !forwardedArgs.length) throw new Error(`Usage: ${usage}`);
        const rawTimeout = flag(flags, "timeout");
        if (Object.hasOwn(flags, "timeout") && rawTimeout === undefined) {
          throw new Error("Use --timeout with a positive integer in seconds.");
        }
        const timeout = rawTimeout === undefined ? 120 : Number(rawTimeout);
        // Preserve argument boundaries when the shell executes this configured command.
        const quoted = forwardedArgs.map((word) =>
          /^[a-zA-Z0-9_./:@=+,\\-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`);
        const gate = addGate(fs, root, args[0], quoted.join(" "), timeout);
        observeActivity(fs, root, { type: "verification.gate-added", gate: gate.name }, warn);
        emit(json ? gate : `Added gate ${gate.name}: ${gate.command}`);
        return 0;
      },
    },
  ],
};
