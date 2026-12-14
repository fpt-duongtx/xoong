# ADR-0027: Codemods for every breaking change, `xoong upgrade`

Status: Accepted, implemented in 0.0.66 (`xoong upgrade`, three codemods, the changelog rule, `upgrade_preview`). Differences: `--to` stops at a version, and `--operations` names the table the result is checked against; the lockfile names the new version after `npm update`, so the command is run before the update (or with `--from`), see [upgrading.md](../upgrading.md); `breaking: none` lines need no marker; the changelog rule applies to every `breaking:` line, and the eight old ones that were real breaks carry theirs (`codemod: none` for the five before 0.0.50 and the two behaviour changes); `transform` also gets no `operations`, the check runs after it instead (in memory, so a dry run reports too); `upgrade_preview` takes files as text and `from`/`to`; the `fix` of a `check` finding does not name a codemod yet, because `check` has no finding for removed syntax. Implements principle 9 of [design-principles.md](../design-principles.md) ("every breaking change ships with a codemod") and
milestone 0.8 of the roadmap.

## Context

The HTML syntax is Draft, and `CHANGELOG.md` holds 53 `breaking:` lines so far, each with a migration note written for people. None has a
codemod. In a project written mostly by assistants this matters more: the code follows whatever the assistant learned, often an older syntax, and
the person did not write it and does not remember it.

xoong has what a codemod needs: an HTML parser in the CLI (`parse5`, used by `xoong check`), the JS/TS checks for `html` templates and client
calls, the operations table, and `xoong check` itself to confirm the result.

## Decision

**Each breaking change ships a codemod module in `@xoong/cli`. `xoong upgrade` runs the ones between the project's version and the installed one,
shows the diff, and writes only when asked.**

1. **A codemod is a module** in `packages/cli/src/codemods/<version>-<slug>.js`:
   `{ version, title, changelog, files: ['**/*.html', '**/*.{js,ts}'], transform(source, { path, operations }) => { source, notes } }`.
   It is a pure function on text. Edits are made on parse locations (parse5 source positions for HTML, a tokenizer for JS template literals)
   and applied as text splices, so formatting, comments and everything not touched stay byte for byte.
2. **`xoong upgrade [--from 0.0.60] [--write]`** reads the version from the lockfile (or `--from`), runs every codemod newer than it in
   order, prints a unified diff and the `notes` (what it could not change, with the file and line), and runs `xoong check` on the result. Without
   `--write` it changes nothing. With `--write` it refuses to run on a dirty git tree unless `--force`.
3. **The changelog rule.** A `breaking:` line in `CHANGELOG.md` must name its codemod (`codemod: 0.0.66-pager-hidden`) or say `codemod: none`
   with the reason (a behaviour change with nothing to rewrite). A test in the repo enforces this for new entries.
4. **Tests are fixtures.** Each codemod has `before/` and `after/` fixture files; the test runs the transform and also asserts it is
   idempotent (running it twice changes nothing).
5. **Assistants.** The MCP server gets `upgrade_preview` (the diff and notes for given files) so an assistant upgrades code it is about to edit,
   and `check` findings for removed syntax name the codemod in their `fix`.
6. **Backfill.** Codemods are written for the breaking changes since 0.0.50 that are mechanical (renamed attributes, moved options, changed
   defaults with an explicit old value). Older ones get `codemod: none` and stay documented as today.

## Why this way

* Text splices on parse locations keep the diff minimal, which is what makes a person trust `--write`.
* Pure functions with fixtures are easy to write per change; the release that breaks something is the one that pays for its codemod.
* `xoong check` after the transform closes the loop: the upgrade is done when check is clean.

## Consequences

+ Upgrading a 0.0.x project becomes a command and a review of the diff.
+ The stability promise of 1.0 has its tool before 1.0.
- Every breaking change costs a codemod and fixtures; this is intended friction.
- Codemods cannot fix behaviour changes; their notes point to the changelog entry.

## Not in this decision

Upgrading the user's own JavaScript beyond xoong calls, a general AST rewriting framework, and codemods for other frameworks (migrating a React
app is a separate question).
