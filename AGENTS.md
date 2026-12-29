# Command Snippets

Monorepo for Command Snippets (Bun workspaces sharing root `bun.lock` and
`bunfig.toml`). See [README.md](README.md) for layout and setup,
[packages/frontend/AGENTS.md](packages/frontend/AGENTS.md) for frontend rules,
and `docs/` for [CI and merge gate](docs/ci-merge-gate.md),
[dependency updates](docs/dependencies.md), and
[click tracking](docs/click-tracking.md).

## Conventions

- Use the Bun and Node versions pinned in `.mise.toml`.
- Never edit managed skills or generated permission rules; after changing the
  `@a2f0/agent-tool` pin, `skills`, or `permissions` in `agent-tool.json`, run
  `bun run agents:sync` and commit lockfile, skills, rules, and
  `.agent-tool-*.json` manifests together.
- Never suppress or loosen lint or knip to pass; delete dead code instead.
  Biome exceptions to preserve: keep `useAwaitThenable` deferred while it
  misclassifies React's awaited async `act` (do not remove that `await`), and
  keep blanket switch exhaustiveness deferred for narrowed-union false
  positives.
- `bun run check` validates root tooling only; also run each affected package's
  documented checks (`packages/*/README.md`).
- Before review, run `bun run agent-tool versions prepare <base-oid>` so
  changed `packages/frontend` and `packages/backend-v2` bump one patch beyond
  base in the shared `bun.lock` (preserving deliberate major/minor releases).
- Put reusable workflow mechanics in `@a2f0/agent-tool` and repository policy
  here (`scripts/README.md`); preserve all callers when moving scripts.
- Read [docs/dependencies.md](docs/dependencies.md) before upgrades; reconcile
  reusable constraints in place and put run-specific evidence in the PR.

## Output capture

Use `bun run agent-tool bun test [--cwd <pkg>] --log` for Bun tests and
`bun run agent:run --label <name> -- <cmd>` for noisy commands and package
coverage; inspect `bun run agent:logs <path>` for warnings. Run `bun run check`
and reviews directly.

## Disk space

Never stop or ask on low disk/`ENOSPC`: run `bun run agent-tool space --ensure
20 --apply` before heavy builds/tests and continue. If still short, follow
`space-cleanup`.

## State machines

Make implicit state machines explicit (`explicit-state-machines`). Under
`packages/frontend/src/`, tag state unions with `status` (`step` for dialogs),
export a pure `transition<Name>(state, event)` next to its hook or component
ending in `assertNever` and tested with `it.each` tables (see
`components/entries/useReuseHistory.ts` and
`components/analytics/analyticsRead.ts`), and carry a request number on loading
states. Machines cluster in frontend data reads, `lib/sync`, and File menu
restore/data-version dialogs (`menu/file/menuItems`).

## Review focus

Flag as blocking: security issues (auth, cross-user data exposure, secrets in
code or logs), public API behavior changes clients depend on, data loss or
migration hazards, and missing tests for new behavior. Keep findings to one
line each with a `file:line` reference.
