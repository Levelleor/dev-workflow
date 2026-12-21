---
id: STORY-0009
type: story
summary: Maintain a single current project handoff, searchable activity history, and optional operational diagnostics.
status: implemented
created_at: 2026-12-21
parent: PRD-0001
depends_on: []
priority: 3
related: []
---

# Project continuity through NOW, handoffs and activity history

## Outcome

Give returning agents a portable and dependable view of current project work, including exploratory activity without a story.

## Acceptance criteria

Maintain one CLI-owned docs/NOW.md using validated YAML metadata and free-form Markdown per activity. Support multiple activities, explicit targeted handoffs and closure, read-only now and filtered history commands with JSON output. Automatically capture task lifecycle, notes, knowledge changes and verification outcomes, preserve prior handoffs, and warn about stale or missing context. Use safe updates, recover from interrupted writes, keep diagnostics opt-in and rotating, avoid logging secrets or raw tool output. Ship workflow instructions and scaffold support. Keep the standalone CLI independent of LLM providers and agent lifecycle hooks. Full cross-worktree coordination is deferred.

## Verification plan

Run npm run check and all registered gates. Cover empty and existing projects, parallel activity preservation, lifecycle integration, journal filtering and recovery, staleness, diagnostic rotation and malformed input.

## Notes

### N001
Implemented single generated docs/NOW.md, local structured history and optional rotating debugging. Existing CLI operations record events, and current records reconcile interrupted or missing observations. Handoffs use explicit activity IDs and file/stdin Markdown. Default storage is Git-ignored per checkout. Agent-specific hooks and shared cross-worktree storage remain outside scope.
