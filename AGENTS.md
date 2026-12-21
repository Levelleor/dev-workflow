# Agent entry point: dev-workflow

This repository builds `agentctl` and uses it for its own planning. Pi loads this file automatically; Markdown links below are **references**, not automatically included documents.

## Start work

Run `agentctl now` at the beginning of a working session to recover current activities, handoffs and blockers. Resume an active story using `agentctl task getcontext`.

1. Run `agentctl task claim next` to choose by priority, or `agentctl task claim STORY-0001` to select an exact task. Both return the claimed story ID, title and status without context. Exit code 2 explains when a claim is unavailable.
2. Run `agentctl task getcontext [STORY-0001]` to retrieve the full implementation context after claiming, or to resume an in-progress task. Do not manually traverse planning files when `agentctl` provides their context.
3. Implement and test with `npm run check`, then run `agentctl task complete [STORY-0001]`. Completion runs all registered gates; only a successful run marks work **implemented**, not independently reviewed or integrated.
4. Record task discoveries with `agentctl task notes add "text"`; use `agentctl task notes list` to review them. For another story, specify its ID after `task`.
5. Use `agentctl verify` for all registered checks, `agentctl verify list` to inspect gates, or `agentctl verify NAME` for one. New checks may be appended with `verify add NAME -- COMMAND`; never weaken existing checks.
6. Use `agentctl --help` for command usage and `--json` for structured results.

## Working conventions

- Access durable planning and knowledge via `agentctl work`, `agentctl knowledge` and `agentctl task`.
- Create records with `agentctl work add -h`, `agentctl knowledge add -h`, or `agentctl knowledge capture -h` for section names and examples. Provide `--summary` when creating records to describe their purpose and scope. Use `agentctl docs lint` after editing docs directly.
- Find records with `agentctl knowledge search "topic"` or `agentctl work search "topic"`. Discover with `list --fields id,title,status,summary --json` or `search "topic" --fields id,summary,excerpt --limit 10 --json`. Investigate shortlisted records with `search "topic" --ids ID,ID --group-by none --limit 20 --json` (or use a native regex such as `'/token|usage/i'`). Use known sections or full bodies only when necessary; use full `task getcontext` for the claimed assignment. Use `agentctl knowledge --help` or `agentctl work --help` for filters and dependency lookup.
- Do not silently rewrite requirements, accepted decisions or trusted check policy.
- Maintain stable record IDs and links; record design uncertainty explicitly.
- Never commit secrets, transcripts or `.agentctl/runtime/`.
- Current sequential baseline: one in-progress task per working tree, serial integration. Ultracode is the legacy implementation. For new architecture work follow accepted ADR-0004 through ADR-0006 (Pi SDK extension, modular agentctl backends, mandatory human validation). The successor is not yet implemented.

## Reference map (not automatically followed)

- [Project goals](docs/product/PRD-0001.md)
- [Architecture](docs/architecture/overview.md)
- [Knowledge conventions](docs/knowledge/README.md)
- [Decision index](docs/decisions/README.md)
- [Pi-native harness brainstorming](docs/knowledge/brainstorming/BRAINSTORM-0001-pi-native-development-harness.md)
- [Work index](docs/work/README.md)
- [Workflow design](workflows/feature.md)

The `.agentctl/project.yaml` configuration explicitly selects project context to include and optional documents to reference. Pi itself does not recursively expand these Markdown links.

## Project continuity

- Use `agentctl handoff save STORY-ID --body-file=-` for meaningful progress on a claimed story. Use `agentctl handoff save --title "Topic" --activity brainstorming --body-file=-` for exploratory work without a story. The command returns an activity ID. Update that ID across turns and close standalone activities with `agentctl handoff close ACT-ID`.
- Update the relevant handoff when decisions, direction, blockers or progress materially change, and before pausing or yielding after meaningful work. Include what happened, open questions, decisions versus proposals and the suggested continuation. Routine exchanges need no update.
- `agentctl` maintains the single Git-tracked `docs/NOW.md`. Commit and synchronize it with the corresponding project records when switching machines. It may be empty when no work is active. Use `agentctl history` for previous handoffs on the current machine. Activity history and debug logs remain local under `.agentctl/runtime/`; never commit them. Keep secrets and transcripts out of handoffs. Record durable requirements and accepted decisions in their normal knowledge records.
