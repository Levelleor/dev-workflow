# agentctl

**Status:** working CLI foundation for repository setup and knowledge records. Ultracode agent execution is not yet connected.

The npm package is `@levelleor/agentctl` and the executable is `agentctl`. Once a version is published, run `npx @levelleor/agentctl --help` to use it.

The CLI and its bundled repository templates are licensed under the [Apache License, Version 2.0](LICENSE).

## Commands

```sh
agentctl init                   # install templates without overwriting files
agentctl doctor                 # inspect configuration and documents
agentctl docs lint --json       # verify frontmatter, relationships, and local links
agentctl status --json          # machine-readable task counts
agentctl now                    # current project activity and handoffs
agentctl history --since 7d      # recent project activity
agentctl knowledge add --type prd --title "My product"
agentctl work add --title "First feature" --parent PRD-0001
agentctl work list --json
agentctl knowledge capture "Research note"
agentctl config show
agentctl config get models.roles.worker.model
agentctl config set models.roles.worker.thinking high
agentctl verify                          # run all registered gates
agentctl verify list                     # list gates and commands
agentctl verify scaffold                 # run only the scaffold gate
agentctl verify add unit -- npm test     # register a new gate (no overwrites)
agentctl verify add browser --timeout 600 -- npx playwright test
agentctl verify --profile scaffold       # legacy named profile
```

Commands operate on the project containing the current working directory. `init` works in a new or existing directory; it creates missing files, manages continuity-related Git rules, and preserves existing `AGENTS.md`, documents and configuration files.

Run `agentctl --help` for the command list. Use `-h`, `--help`, or the `help` command for any subcommand's usage. For example, `agentctl task claim -h` and `agentctl help task claim` show the same manual. Help works outside a project.

Record creation allocates stable IDs, validates required relationships and adds links to the relevant category index. New stories begin pending. Verification executes registered shell commands but is **not yet an isolated, security-hardened acceptance verifier** and does not issue signed revision-bound receipts.

## Author records through the CLI

Use `agentctl knowledge add -h`, `agentctl work add -h`, or `agentctl knowledge capture -h` for the available metadata flags, section names, and input examples. Add `--type adr` to knowledge creation help to list the ADR sections.

```sh
agentctl work add --title "Improve retries" --parent PRD-0001 \
  --depends-on STORY-0001 \
  --section 'outcome=Retry transient errors.' \
  --section-file acceptance-criteria=criteria.md

agentctl knowledge add --type adr --title "Choose SQLite" \
  --section-file decision=- <<'MARKDOWN'
> Use SQLite's WAL mode for concurrent reads.

Set `journal_mode` explicitly at startup.
MARKDOWN
```

Repeat `--section NAME=TEXT` or `--section-file NAME=PATH` for different sections. Use `NAME=-` with a single `--section-file` to read from stdin. File paths are relative to your working directory. Links in the content are relative to the generated document. The CLI generates frontmatter and headings, and uses empty sections for omitted content. Use `task notes add` for the story's managed Notes section.

**Creation JSON contract:** `work add`, `knowledge add` and `knowledge capture` return only `{ "id": "STORY-0001", "status": "pending", "file": "/project/docs/work/items/STORY-0001-example.md" }` (actual record type, status and path vary). This replaces the previous full-record response; use `work show ID --json` or `knowledge show ID --json` to retrieve metadata and body when needed. The `file` path retains its existing semantics.

Run `agentctl docs lint` after direct edits. The scan checks Markdown under `docs/` and the workflow records it can reference under `workflows/`. It validates frontmatter, record IDs and relationships, task notes, repository paths, and Markdown heading anchors. It performs no network requests for external links. `doctor` includes the same diagnostics, and this repository runs the scan in its `docs` verification gate and CI.

## Record lookup

Use `research` for sources, findings and trade-offs, and `brainstorm` for ideas and the reasons options were set aside. Both start as drafts. Research records live in `docs/knowledge/research/` with `RESEARCH-` IDs. Brainstorming records live in `docs/knowledge/brainstorming/` with `BRAINSTORM-` IDs. Both are included in knowledge lists and search.

```sh
agentctl knowledge add --type research --title "Evaluate storage options"
agentctl knowledge add --type brainstorm --title "Explore storage designs" --related RESEARCH-0001
agentctl knowledge add --type adr --title "Choose SQLite" --related RESEARCH-0001,BRAINSTORM-0001
agentctl knowledge search "storage" --type research
agentctl knowledge list --type brainstorm --related-to RESEARCH-0001
```

```sh
agentctl knowledge search "task claims" --type adr --status accepted
agentctl knowledge show ADR-0001 --body
agentctl knowledge list --type note --source STORY-0001
agentctl work search "verification gate" --parent PRD-0001
agentctl work list --depends-on STORY-0001
agentctl work list --dependencies-of STORY-0001 --transitive --fields id,title,body
agentctl work blockers 1 2 STORY-0003 --json
agentctl work blockers --json
```

Search matches all words case-insensitively across a record's ID, title, and body. It ranks title matches higher and returns a short matching excerpt when available. Plain queries remain literal (for example, `config.json` matches the literal dot). Use JavaScript-style `/pattern/flags` for native regex, with case sensitivity and other flags controlled by the expression itself. A slash-leading query must use this notation; escape literal slashes within the pattern when needed. No regex flag is required.

```sh
agentctl work search "token usage" --fields id,summary --limit 10 --json
agentctl work search '/token|usage/i' --ids 43,49 --group-by none --limit 20 --json
agentctl knowledge search '/^## Context/m' --ids ADR-0001,PRD-0001 --group-by id --json
```

`--ids LIST` restricts either search command to comma-separated record IDs; work accepts numeric story IDs. IDs are deduplicated and all validated before filters apply. Scope combines with type, status, relationship and date filters.

Without grouping, search discovers records. `--group-by none` instead returns individual matching body passages as `{ id, line, match }`; `--group-by id` returns `{ id, matches: [{ line, match }] }` per matching record. Plain words must occur on the same body line in passage modes. Regex scans the entire body, including headings, with native flags (including multiline and dot-all), returning one passage per starting line even if several matches start there. A multiline match can include multiple lines. Line numbers are one-based in the original Markdown file, including frontmatter. Passages follow canonical ID and line order; each is bounded to 240 Unicode characters, with ellipses marking truncation. Regex evaluation is interrupted after a two-second batch budget and returns an error without partial results. Scope complex expressions to selected records.

All list and search commands return `{ results }`, including empty results, unless `--limit N` is explicitly supplied. Only then are `total` and `hasMore` included. Discovery limits count records; passage limits count matching passages **before grouping**, as does `total` in either passage mode. There is no implicit limit. Use explicit limits to control agent context size.

Passage projections allow record fields and metadata other than `body`, plus `line,match` for ungrouped results or `matches` for grouped results. Grouped `matches` always contains line and match objects. The query-specific `excerpt` field is available only in default discovery. For example, `--group-by none --fields id,line,match` or `--group-by id --fields id,title,matches`.

Filters combine with AND. Use `--related-to ID` and `--supersedes ID` to match IDs in those frontmatter lists, and `--source ID` or `--parent ID` to match a record's source or parent. Stories also support `--priority 1..5`, with missing priority treated as 3.

Date filters use `created_at` and `accepted_at` in `YYYY-MM-DD` format. The `--created-since` and `--accepted-since` bounds include the specified day. The `--created-before` and `--accepted-before` bounds exclude it. New records get a UTC creation date. Add `accepted_at` when recording acceptance. Undated records are skipped when filtering on that date.

Dependency lookup uses the story IDs in `depends_on` and `blocked_by`. It follows direct links by default. Add `--transitive` for indirect links. Other filters apply to the returned stories. `work blockers` reports unresolved dependencies and other per-story blockers using the task claimer's rules. Supply one or more canonical or numeric story IDs (for example, `54` means `STORY-0054`); repeated IDs are deduplicated. Without IDs, only blocked pending/ready stories are returned. Explicit IDs always include a result, even when there are no blockers. An empty list of reasons does not imply a story is claimable: status and active-task ownership are checked separately by `task claim`.

**JSON contract change:** `work blockers --json` now always returns an object keyed by canonical story ID, even for a single ID. For example:

```json
{
  "STORY-0001": ["Awaiting approval"],
  "STORY-0002": []
}
```

An empty automatic scan returns `{}`. Unknown, malformed or ambiguous IDs fail with exit code 1 and no partial result. JSON indentation and `task claim` diagnostics are unchanged.

Use `--fields` to select comma-separated fields for show, list and search results. Every projected record is an object, even with one field; explicitly selected but absent fields are `null`. `file`, `blocked`, `blocked_reason` and `deferred_reason` are also available; `excerpt` is search-only.

For discovery, use `--fields id,title,status,summary`. `summary` is an optional authored frontmatter string (set with `--summary TEXT` on record creation) or a deterministic extract from the preferred introductory section: Outcome for stories, Problem for PRDs/brainstorms, Decision for ADRs, Discovery for notes, Question for research. If that section has no usable prose, the first meaningful prose/list content is used; empty records yield `null`. Summaries are bounded to 400 Unicode characters including any ellipsis. No model calls are made. Authored summaries are validated by `docs lint`; update them when requirements change. Search excerpts remain short query-specific matches, separate from summaries. Existing default result fields are unchanged.

Both show commands accept one or more IDs, deduplicate aliases and preserve request order. `work show` accepts numeric story IDs, while `knowledge show` accepts canonical IDs for knowledge records. Missing, invalid, ambiguous or incompatible IDs fail without partial output.

```sh
agentctl work show 54 55 --fields status --json
agentctl work show 54 55 --fields title,summary --json
agentctl work show 54 55 --section outcome,acceptance-criteria --json
agentctl knowledge show PRD-0001 ADR-0001 --body --json
```

```json
{
  "STORY-0054": {"status": "pending"},
  "STORY-0055": {"status": "implemented"}
}
```

Full show JSON uses the same canonical ID keys, with flattened frontmatter, canonical type/title/status/file/body and no redundant ID. The body has no frontmatter or leading blank lines. Custom metadata is retained; canonical properties take precedence, and conflicting custom values (including a custom `frontmatter` property) are preserved in a reserved `frontmatter` object only when needed. Identical redundant values are omitted. The absolute file path is unchanged. Explicit `--fields id` still returns an ID field. `--body --json` returns an ID-keyed map of Markdown strings; it cannot be combined with `--fields`. Single-record plain Markdown output is unchanged; batched plain output labels and separates records. `--section NAME[,NAME...]` selects exact Markdown from level-two headings using lowercase slugs (e.g. `acceptance-criteria`); nested headings and code fences are preserved, missing sections return `null`, and present empty sections return `""`. Ambiguous matching headings fail the entire batch. Section mode cannot be combined with `--body` or `--fields` and returns ID-keyed section objects even for one section.

**JSON migration:** Consumers of the previous single-record JSON must access `response[id]` instead of `response`; frontmatter fields are directly on that record. Body-only callers also access `response[id]`. Unlimited list callers must use `response.results` instead of treating the response as an array. Limited list and search envelopes are unchanged. Unlimited search now returns only `{ results }`; explicitly supply `--limit` if you need pagination metadata or the previous ten-record cap. See `agentctl knowledge --help` or `agentctl work --help` for available filters and fields.

## Development

Requires Node.js 24 or newer. From the monorepo root:

```sh
npm install
npm run check
node packages/cli/dist/index.js --help
```

Unit tests use Vitest and memfs, injected into the CLI's filesystem interface; no real repositories or cloud services are touched.

The production CLI is built with TypeScript and includes its repository templates in `dist/templates/`. See [architecture](../../docs/architecture/overview.md).

## Publishing

The version in this workspace's `package.json` is the release version. On a release preparation branch, run the following from the monorepo root with the version you intend to publish. Commit the manifest and lockfile and merge the change to `main`.

```sh
npm version 0.2.0 --workspace @levelleor/agentctl --no-git-tag-version --package-lock-only --ignore-scripts
```

Tag the reviewed `main` commit that contains the matching version and push the tag. That starts [Publish agentctl to npm](../../.github/workflows/publish-agentctl.yml).

```sh
git switch main
git pull --ff-only
git tag agentctl-v0.2.0
git push origin agentctl-v0.2.0
```

The workflow builds the tagged commit, runs the `release` verification profile, and exercises the installed tarball before publishing it to npm. A manual run from `main` requires its checked-out commit to match the tag. To rerun a failed release, use **Re-run failed jobs** on the original run, or dispatch with `gh workflow run publish-agentctl.yml --ref agentctl-v0.2.0` after the workflow has run once.

### npm setup

On npmjs.com, configure a [GitHub Actions trusted publisher](https://docs.npmjs.com/trusted-publishers/) for `@levelleor/agentctl` with owner `Levelleor`, repository `dev-workflow`, workflow filename `publish-agentctl.yml`, and permission for direct `npm publish`. Complete a workflow publish within two days of adding the trusted publisher.

For a new package, an npm scope maintainer can publish the first version interactively. Push the release tag and download the verified `agentctl-VERSION` artifact from the workflow run. Once the verification steps pass, extract that artifact and run `npm publish ./levelleor-agentctl-VERSION.tgz --access public` with an authenticated npm account. Configure the trusted publisher when the next version is ready to ship.

## Sequential task workflow

```sh
agentctl task claim next                 # select by priority and return claimed task metadata
agentctl task claim STORY-0001 --json    # explicitly claim a task by stable ID; JSON contains task ID/status
agentctl task getcontext STORY-0001      # assemble full context for the claimed task
agentctl task complete STORY-0001        # run all gates, then mark implemented if they pass
```

Task IDs are canonical identifiers such as `STORY-0001`, not file names. All story-specific CLI arguments accept numeric shorthand (`54` → `STORY-0054`), including task lifecycle commands, explicit note targets, `work show`, `work blockers`, dependency filters, and `work add --depends-on` / `--blocked-by`. IDs in output and stored relationships remain canonical. Mixed-record-type arguments such as `knowledge show`, `--source` and `--related` still require full IDs. For task commands, `getcontext` and `complete` may omit the ID when exactly one task is active. `claim next` selects by priority, while `claim STORY-0001` deliberately chooses that specific task and still enforces dependencies, status and single-task ownership.

New stories start `pending`. Optional frontmatter includes `priority: 1` (highest) to `5` (lowest), `depends_on: [STORY-0001]`, and `blocked: true` with a non-empty `blocked_reason` string. Claimed tasks become `in-progress`; `complete` runs every registered gate and changes the status to `implemented` only on success. Proposed and deferred stories are not claimable. Dependencies count as resolved when implemented/completed/accepted.

To record a story for future consideration or postpone existing work:

```sh
agentctl work add --title "Explore caching" --parent PRD-0001 --status deferred --reason "Revisit after prerequisites"
agentctl task defer STORY-0001 --reason "Revisit after prerequisites"
agentctl work list --status deferred --fields id,summary,deferred_reason
agentctl task resume STORY-0001
```

Creation accepts `pending` (default), `ready`, `proposed`, or `deferred`. Creating deferred work or deferring an existing story requires `--reason TEXT`, persisted as `deferred_reason`; resume clears that field atomically with the status change, independently of blockers. Existing deferred stories without a reason remain resumable but must receive a non-empty `deferred_reason` to pass docs lint. Reasons on non-deferred stories are invalid. Defer accepts proposed, pending, ready, and in-progress stories; stop any running worker first, since deferring an active story releases its task slot without reverting changes. Resume accepts only deferred stories and returns them to pending without claiming them. Existing dependency, priority, and ownership checks still apply at claim time. Both transition commands require an explicit story ID and support `--json`. Deferred work is excluded from active counts and does not resolve dependencies.

`.agentctl/project.yaml` defines `context.include` for common project documents and `context.reference` for optional paths. The complete prompt embeds the story, parent PRD, relevant accepted decisions and active task plan where present. Context collection and rendering are separate: `agentctl task getcontext` returns the Markdown assignment; `agentctl task getcontext --json` returns only `{ id, prompt }`; `agentctl task getcontext --json --structured` returns `{ task, project, related, references }` without a prompt. `--structured` requires `--json`. This replaces the former combined JSON response and avoids sending document content twice. Consumers needing task metadata or individual documents should use the structured mode; consumers using the prompt should validate `id` instead of `task.id`. Missing essential context makes `getcontext` fail, but the claim remains in-progress; correct the missing document and retry with the same ID. `agentctl config show --json` returns the configured models, optional thinking levels and retry budgets together; task context and gate reads remain separate.

The repository's task Markdown is Git tracked. The process-level `.agentctl/runtime/task.lock` is ignored by Git and protects concurrent claims **within one working tree**. It does not coordinate separate worktrees, machines, or stale locks after crashes. The first Ultracode integration must retain the single-writer constraint until shared coordination is implemented.

Explicit blockers are separate from dependency blockers:

```sh
agentctl task block STORY-0001 --reason "Awaiting schema approval"
agentctl work blockers STORY-0001 --json
agentctl task unblock STORY-0001
```

Block accepts proposed, pending or ready stories and updates an existing explicit reason. Unblock removes both `blocked` and `blocked_reason`, without changing status or dependency IDs. Both support `--json`. Claim and blocker inspection report the configured reason alongside any unresolved dependencies. Legacy `blocked: true` without a reason remains unclaimable and reports "Explicitly blocked (no reason provided)"; document lint flags the missing reason until it is supplied or cleared.

Use `agentctl task --help` for the task commands or `agentctl task claim --help` for claim options and examples.


## Verification gates

Each gate is a named command in `.agentctl/checks.yaml`, independent of the project's language or test framework. The gate succeeds only with exit code 0. `agentctl verify` executes **all** registered gates, in name order, collecting failures rather than stopping at the first. `agentctl verify <name>` executes one gate; `agentctl verify list` lists them. Existing `--profile <name>` selections continue to work. Missing or empty selected profiles are blocked by `policy.unconfiguredProfile: block` (the only supported value). Unknown or permissive policy values are rejected; omitting the policy still fails closed.

Register a gate with `agentctl verify add <name> [--timeout SECONDS] -- <command> [args...]`. The `--` delimiter preserves command options. Existing gates cannot be overwritten by this command. Changes are Git-tracked and should be reviewed because registered shell commands run with the invoking user's privileges. There is no gate removal or modification command in this milestone.

Use `--json` for machine-readable verification results. By default, passing checks contain only `name` and `passed`; failed checks retain their command, timeout, exit code, elapsed time, timeout state and bounded stdout/stderr. All checks remain objects in an ordered array, including repeated gates in profiles. Both `verify` and `task complete` use the same output contract (nested under `verification` for completion). Plain text prints a short pass line for passing gates and detailed output for failures.

```sh
agentctl verify --json
agentctl verify --verbose --json
agentctl task complete 54 --verbose --json
```

```json
{"selection":"all","passed":true,"checks":[{"name":"unit","passed":true}]}
```

**JSON migration:** Successful receipts omit detailed fields by default. Use `--verbose` for full receipts in JSON or detailed plain text. Verbose is a boolean flag, not a value or a gate selection; it does not change which gates run or their outcomes. A timeout or execution failure remains a failure, and policy refusals before gate execution do not invent a receipt. CLI exit code is 1 when any selected gate fails or configuration is invalid. No gates is an error for `verify`, not a pass.

`task complete` runs every registered gate afresh and returns exit 1 with diagnostics (including `verification` receipts in JSON when gates ran) on failure. Claiming records the original gate definitions in the ignored `.agentctl/runtime/task-claim.json`. New gates may be added; removal, command changes or shorter timeouts of original gates prevent completion. A missing or invalid claim snapshot blocks completion; for tasks already in progress before upgrading, the coordinator must review the trusted policy, defer the story, resume it to pending and claim it again. Changes to the task, claim or checks configuration during successful execution invalidate the attempt. This is local coordination, not a security boundary against arbitrary filesystem or source edits. No cached receipts or override flags are accepted.

## Task notes

```sh
agentctl task notes add "Investigate timeout"             # current in-progress story
agentctl task notes list
agentctl task notes remove N001
agentctl task STORY-0002 notes add "Investigate timeout"  # explicit story
agentctl task STORY-0002 notes list --json
```

Notes live in the task Markdown under `## Notes` with IDs `N001`, `N002`, etc. IDs are never reused after deletion. They can be accessed on a particular task even when it is not in progress. Without a task ID, exactly one task must be in progress. Since notes are part of the task document, `task getcontext` includes them automatically.

Task-specific notes are distinct from `knowledge capture`, which records wider discoveries in the knowledge inbox. A note may stand alone: `agentctl knowledge capture "Provider limitation" --section 'discovery=Requests must execute sequentially.'`. Supply `--source ID` only when an existing canonical record provides useful provenance. The source is validated when supplied and omitted from frontmatter otherwise; both forms are searchable.

## Project continuity

Start sessions with `agentctl now` or `agentctl now --json`. The CLI combines current story records, workspace status, blockers, historical verification and the latest active handoffs. Run `agentctl init` to create missing continuity files in a project.

```sh
agentctl handoff save --title "Explore storage" --activity brainstorming --body-file=- <<'MARKDOWN'
Discussed local storage options. Awaiting feedback on durability.
Next: compare recovery after interrupted writes.
MARKDOWN

# Use the returned activity ID for subsequent updates.
agentctl handoff save ACT-000001 --text "The user prefers a single versioned handoff file."
agentctl handoff save STORY-0001 --body-file=progress.md
agentctl handoff close ACT-000001
agentctl history --activity ACT-000001
agentctl history --story 1 --type verification --json
agentctl history --since 7d --limit 50
```

The CLI owns one generated `docs/NOW.md` per project. Its YAML schema contains activity IDs, kinds, titles, lifecycle state, timestamps and verification references. Each activity has its own Markdown body. Story activity is derived from the actual in-progress story, and completion or deferral removes it from the current view. Closing standalone activity preserves its history. Multiple standalone activities can coexist with a story.

The append-only local event journal lives in `.agentctl/runtime/history/events.jsonl`. It stores saved and previous handoff bodies, successful CLI task and record mutations, and completed verification receipts without command arguments, shell output or transcripts. The journal and debug logs stay Git-ignored. Explicit handoff content is retained, so omit secrets.

Commit and push `docs/NOW.md` with the corresponding work and knowledge records when switching machines. On the destination machine, pull the same branch and run `agentctl now`. The portable snapshot retains active activity IDs, narrative, freshness and latest verification evidence. The new checkout starts with its own local activity history. An empty activities list is valid when no work is active. Git synchronization remains explicit, and the CLI configures LF line endings for NOW. If moving an active claim, securely transfer the existing ignored `.agentctl/runtime/task-claim.json` as well to preserve its claim-time verification policy. Without it, context is recoverable but task completion refuses until the coordinator restores the baseline or reviews and reclaims the task.

The record lock serializes updates. The CLI atomically writes NOW when current activity changes and independently attempts to append the local journal event. Missing or unreadable local history never prevents reading or updating a valid NOW. A failed snapshot write leaves its previous version intact. Current story records are reconciled on read so that completed or deferred stories do not appear active. After a story has been deferred or completed, retrieve its previous handoff through local history if needed. If a killed writer leaves the existing task lock behind, ensure no coordinator is running before removing the abandoned lock. Use one writer at a time across checkouts and synchronize before switching; Git does not coordinate concurrent writers.

Handoff freshness indicates subsequent scoped CLI activity, including potentially relevant unscoped knowledge and verification changes. It cannot detect unrecorded conversation or file edits. Verification is historical evidence, with its observed starting Git revision and dirty state when available. NOW retains the latest receipt for each active activity; detailed history remains local. It is never a current-revision acceptance receipt. `agentctl now` reads without modifying continuity files.

Enable operational debugging with `AGENTCTL_DEBUG=1 agentctl COMMAND`. The optional local `.agentctl/runtime/logs/agentctl.log` records command names, exit codes and durations, with one rotated backup at 256 KiB. It excludes command arguments and raw output. Debugging is independent of the persistent activity journal.

Agents should save handoffs during meaningful work and before yielding. No agent integration or additional model is required.
