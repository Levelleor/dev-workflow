---
id: STORY-0010
type: story
status: implemented
created_at: 2026-12-21
summary: Synchronize active project handoffs across machines through Git
  while retaining detailed activity history locally.
parent: PRD-0001
depends_on:
  - STORY-0009
priority: 3
related: []
---

# Portable project continuity through Git

## Outcome

Resume active project activities and handoffs from another machine after transferring the project through Git.

## Acceptance criteria

Generate and track docs/NOW.md as the single self-contained current handoff. Recover and update active activities even when the destination machine has no local activity history. Keep the activity journal, debug logs and private runtime artifacts ignored. An empty NOW activity list is valid when idle. Keep read commands read-only, detect invalid snapshots, preserve previous handoffs in the local journal when available, and document the sequential Git synchronization workflow. Automatic migration is outside scope at the user's request.

## Verification plan

Exercise new projects, missing or malformed local history, cross-checkout recovery, idle state and historical queries. Run npm run check and all registered gates.

## Notes

### N001
Portable continuity files are now Git-trackable. Existing history was migrated and the original retained under ignored runtime storage. Both files retain LF line endings. Unit tests passed and a real Git clone with no runtime directory recovered the same active handoff and continued its history. Existing private claim-time baseline still needs separate portability approval.

### N002
User removed automatic legacy-journal migration from the approved scope. Keep the already versioned repository history and use the portable files directly.

### N003
User approved revised portability: track only docs/NOW.md. The active handoff must be self-contained across checkouts. Local activity history and debugging remain Git-ignored; NOW may be empty when idle. Remove the previously committed journal from the unmerged branch and merge after CI.
