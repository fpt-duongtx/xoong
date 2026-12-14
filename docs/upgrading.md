# Upgrading xoong: `xoong upgrade` and the codemods

xoong is `0.x` and breaks things on the way to 1.0. Each breaking change ships a **codemod**, a small module in `@xoong/cli` that rewrites
the files it can ([ADR-0027](decisions/0027-codemods.md)). `xoong upgrade` runs the ones between your version and this one.

## Run it

Run it **before** you update the packages, with the new CLI, so the lockfile still names the old version:

```
npx @xoong/cli@next upgrade             # dry run: the diff and the notes, nothing is written
npx @xoong/cli@next upgrade --write     # write the changes
npm update @xoong/core @xoong/cli       # then update the packages
```

If you updated first, pass the version you came from: `xoong upgrade --from 0.0.60`. The version is read from `package-lock.json` (then
`pnpm-lock.yaml`, `yarn.lock`, then the range in `package.json`). `--to 0.0.65` stops at that version.

* Without `--write` nothing changes. The output is a unified diff per file, then the **notes**: what a codemod could not change, or what
  changed meaning, each with the file and line. Those are yours to do by hand.
* With `--write` the command refuses a git tree with uncommitted changes (so the upgrade is one diff to review); `--force` overrides.
* When `.xoong/operations.json` exists, the changed files are checked like `xoong check` does, and the exit code is 1 if the result has an
  error. The upgrade is done when `xoong check` is clean.
* Running it twice changes nothing the second time. `node_modules`, `.git`, `dist` and `.xoong` are skipped.

Codemods edit by text splices, so formatting, comments and everything they do not touch stay byte for byte.

## For assistants

The MCP tool `upgrade_preview` takes `files: [{ path, source }]` and optional `from` and `to`, and returns the diff, the new text of each
changed file and the notes. It writes nothing. Call it on code you are about to edit that was written for an older xoong.

## The codemods

| Id | What it does |
|---|---|
| `0.0.53-inline-scripts` | `--inline-scripts` and `inlineScripts` (in `package.json`, `xoong.config.json`, scripts and JavaScript) accept only `remove` or `error`; any other value becomes `remove` |
| `0.0.65-backend-handler-store` | `createBackendHandler(model, db)` becomes `createBackendHandler(model, createSqliteStore(model, db))` and the import is extended; a note says the result is a handler now, not `{ handler, close }` |
| `0.0.65-problem-details` | `components['schemas']['ErrorResponse']` becomes `ProblemDetails`; a note for each `error.fields` |

A breaking change without a codemod says `codemod: none` and why in [CHANGELOG.md](../CHANGELOG.md): a behaviour change has nothing to
rewrite, and the changes before 0.0.50 are not covered.

## Writing a codemod (for contributors)

Every `breaking:` line of the changelog says `breaking: none`, names a codemod (`codemod: 0.0.66-pager-hidden`), or says
`codemod: none (the reason)`. A test (`packages/cli/test/codemods.test.mjs`) fails for a line that does none of these, and for a codemod
that no line names.

1. Write `packages/cli/src/codemods/<version>-<slug>.js`: `{ version, slug, title, changelog, files: [globs], transform(source, { path }) => { source, notes } }`.
   `version` is the release that ships the break. The function is pure; use `findCalls` and `splice` from `scan.js` for JavaScript.
2. Add it to `CODEMODS` in `codemods/index.js`.
3. Put fixtures in `packages/cli/test/codemods/<id>/before/<path>` and `.../after/<path>`; the test also runs the transform on `after` and
   expects no change (idempotent).
4. Name it in the `breaking:` line of the changelog.
