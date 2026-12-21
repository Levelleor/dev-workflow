# Agent entry point

This repository uses `agentctl` for work planning and task state. Pi loads this file on startup.

Start each working session with `agentctl now` to recover current activity and blockers. Resume an active story with `agentctl task getcontext`.

1. Run `agentctl task claim next` to select by priority or `agentctl task claim STORY-0001` to claim that task directly; both return the claimed story metadata, not its prompt.
2. Run `agentctl task getcontext [STORY-0001]` to load the full task context after claiming or when resuming.
3. Implement and test, then run `agentctl task complete [STORY-0001]`. Completion runs all registered gates and marks work `implemented` only if every gate passes, not independently reviewed or accepted.
4. Record task discoveries with `agentctl task notes add "text"` (or `task STORY-0001 notes add "text"`).
5. Run `agentctl verify` for all gates, `verify list` to inspect them, or `verify NAME` for one. Add missing gates with `verify add NAME -- COMMAND` without weakening existing ones.
6. Use `agentctl --help` for all commands, or `--json` for integration.

Use `agentctl work` and `agentctl knowledge` instead of manually finding planning documents. Project context is declared in `.agentctl/project.yaml`; optional paths are references only.

Find records with `agentctl knowledge search "topic"` or `agentctl work search "topic"`. Discover with `list --fields id,title,status,summary --json` or `search "topic" --fields id,summary,excerpt --limit 10 --json`. Investigate shortlisted records with `search "topic" --ids ID,ID --group-by none --limit 20 --json` (or use a native regex such as `'/token|usage/i'`). Use known sections or full bodies only when necessary; use full `task getcontext` for the claimed assignment. Use `agentctl knowledge --help` or `agentctl work --help` for filters and dependency lookup.

Use `agentctl knowledge add -h` or `agentctl work add -h` for section names and examples of supplying Markdown. Run `agentctl docs lint` after editing docs directly.

Never silently modify accepted requirements, decisions or verification policy merely to pass a task. Never commit credentials or `.agentctl/runtime/`. Parallel worktrees require a shared coordinator.

Provide `--summary` when creating records to describe their purpose and scope.

## Project continuity

- Use `agentctl handoff save STORY-ID --body-file=-` for meaningful progress on a claimed story. Use `agentctl handoff save --title "Topic" --activity brainstorming --body-file=-` for exploratory work without a story. The command returns an activity ID. Update that ID across turns and close standalone activities with `agentctl handoff close ACT-ID`.
- Update the relevant handoff when decisions, direction, blockers or progress materially change, and before pausing or yielding after meaningful work. Include what happened, open questions, decisions versus proposals and the suggested continuation. Routine exchanges need no update.
- `agentctl` maintains the single Git-tracked `docs/NOW.md`. Commit and synchronize it with the corresponding project records when switching machines. It may be empty when no work is active. Use `agentctl history` for previous handoffs on the current machine. Activity history and debug logs remain local under `.agentctl/runtime/`; never commit them. Keep secrets and transcripts out of handoffs. Record durable requirements and accepted decisions in their normal knowledge records.
