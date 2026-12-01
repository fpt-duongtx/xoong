# A new site in a few steps

Status: **proposal**, with [ADR-0015](../decisions/0015-model-and-dev-backend.md). Research of 2026-12-01.

The question: what would make xoong the core of a new website, so that starting one takes a few steps and the person does not write query logic for every endpoint or a client for every screen?

## How many steps today

With an OpenAPI document and a backend that already exist:

1. `xoong new app --spec openapi.json`
2. `cd app && npm install`
3. `npm run dev` (with `--proxy` or `xoong.config.json` pointing to the backend)

Without them there is no start: the person writes a backend and an OpenAPI document first. That is the missing half, and it is where most people stop (the README says so: "a backend with no OpenAPI document and no wish to write one" is a poor fit).

## What others do

Sources are blogs and comparison pages, many of them from the vendors themselves; the points below are the broad picture, not measurements. Check an official page before relying on a detail.

| Tool | What it removes | What it asks for | Lesson for xoong |
|---|---|---|---|
| Rails scaffold | One command writes the model, migration, controller, views and routes for a resource. | A Rails app and Ruby. | The "one resource in one command" step is what people remember. xoong writes only a first list screen today. |
| Django admin | CRUD screens appear from the models, with no code. | Django models. | A model that already exists is the cheapest source of everything else. |
| PostgREST, Hasura, Directus | The API appears from an existing database schema. | A database, and their server in production. | The API from the data description is a solved idea; they own the production server, which xoong will not. |
| PocketBase | One binary: SQLite, a REST API from collections, auth, an admin screen. | Using their storage and server. | A small, self-contained start is what makes people try a tool. xoong can offer the same loop for development only. |
| react-admin, Refine | The same screens work on any backend through a data provider; Refine has a scaffolder. | A data provider per backend, written by hand. | xoong already does this better: the OpenAPI document replaces the hand-written provider. |
| Wasp | A declarative spec generates the front end, the back end, auth and deployment. | Wasp's spec and its stack. | One spec for both halves works, and a big surface (auth, jobs, deploy) is what makes a framework heavy. xoong should take the spec idea and not the surface. |

Sources: [PostgREST, Hasura, Directus, PocketBase compared](https://integrate.io/blog/best-auto-generated-rest-api-tools-for-databases) · [open-source BaaS platforms](https://ossalt.com/guides/best-open-source-baas-platforms-2026) · [react-admin and Refine](https://marmelab.com/blog/2023/07/04/react-admin-vs-refine.html) · [Rails, Laravel and Django compared](https://betterstack.com/community/guides/scaling-python/rails-vs-laravel-vs-django/) · [Wasp](https://dev.to/wasp/what-are-the-best-full-stack-web-app-frameworks-in-2026-3d9m).

## The position that fits xoong

* **Take** the best parts that are small: one description of the data (Wasp, Django), a development loop that works at once (PocketBase), one command per resource (Rails).
* **Leave** what makes them heavy: owning the production server, authentication, jobs, deployment.
* **Keep** the exit: the model exports OpenAPI and SQL, and `xoong check-backend` tests any backend that replaces the dev one. A site can start with the dev backend and move to a real one without changing a screen.

## Proposal: three commands

```bash
npx xoong new my-site --model     # a starter model.json, the project, the first screens
cd my-site && npm install
npm run dev                       # sync + dev backend + the app, restarting on a change of the model
```

What has to exist for that, in the order that gives something usable at each step:

1. **`xoong model`** (ADR-0015): `model.json` to OpenAPI and SQL. Usable alone, since it makes the document that everything else reads.
2. **`xoong backend`** (ADR-0015): the development backend from the same model, tested with `xoong check-backend`.
3. **`xoong dev` runs it all.** When the project has a model, `dev` runs `model`, `sync` and `backend` and watches the model file. One terminal, no proxy flags: the proxy to the dev backend is set up by `dev` itself.
4. **`xoong new --model`** writes a starter model (a small example the person edits) and screens for it. This is the recommended start in the docs; `--spec` stays for people who have a document.
5. **`xoong generate`** (the Rails idea): list, detail and form screens for each entity of the document, not only the first list. It reads `operations.json`, so it works for any backend, not only the dev one.
6. **The exit, written down:** a page that says how a site leaves the dev backend (export OpenAPI and SQL, write or generate the real backend, run `check-backend`).

Not proposed: authentication, deployment, jobs, a hosted service, a second front-end framework. A login screen can be a recipe on the Recipes page that works with any backend that follows the contract.

## Risks

* **The model format becomes a second thing to keep stable.** It stays Draft in 0.0.x with a `breaking:` line when it changes, like the HTML syntax.
* **People use the dev backend in production.** The start message, the docs and the command name say it is for development. The export is the path to production.
* **`@xoong/cli` grows.** All of it is lazily imported, off the browser path; the runtime budgets do not move. A size check on `@xoong/cli` in the tests would keep that honest.
* **Scope creep.** Each request to add auth or deployment is a request to become a framework; the rule is to add to xoong only what every backend benefits from.

## What to settle first

1. SQLite without a dependency (`node:sqlite`) against `engines.node >=22.12`. This decides whether the dev backend can ship with zero dependencies.
2. The shape of `model.json`: a few entity and field types are enough for the first slice, with one entity before relations.
3. Whether `xoong dev` or a separate command runs the backend. The proposal is `dev`, because "one terminal" is the point.
