# An app studio: a whole app from one start

Status: **proposal**, research of 2026-12-11. Depends on ADR-0018 to ADR-0027 and on `xoong generate` (proposed in
[new-site-in-a-few-steps.md](new-site-in-a-few-steps.md), not built).

## The question

Once the pieces exist (a model or any API description, a mock with real data, screens generated per entity, sign-in, permissions, offline,
server rendering, a cache, deploy adapters), a new app with all of it is a few commands. The commands are many, though, and their order and
options are knowledge. Can one place take a person, or an assistant working with a person, from nothing to a running and deployable app, and stay
useful after day one?

## What others do, and the lesson

| Tool | What it gives | What it costs | Lesson |
|---|---|---|---|
| Retool, Appsmith, Budibase | Internal apps from drag and drop on a hosted or self-hosted platform | The app lives in the platform; leaving means rewriting | Speed is real; lock-in is why developers avoid them. |
| Supabase Studio, PocketBase admin, Directus | A visual editor for tables and an API that follows | Their server in production | Editing the data model visually is what people use most. |
| Prisma Studio, Drizzle Studio | A local web UI over a project's own schema and data | Nothing: it is a dev tool over files the project owns | The right shape for xoong: local, over the project's files, optional. |
| v0, Bolt, Lovable | An app generated from a prompt | Code in a stack the person may not read; no contract | Assistants start apps fast; without a contract and a checker the result drifts. |
| schema-tool (fpt-duongtx) | Import a document, preview it as a map, edit types and operations, scaffold a REST resource, export | A separate app; output is code in other stacks | The Map and Details views and "scaffold a resource" are the editing gestures to keep. |

## The position

**`xoong studio` is a local tool over the project's files, like Prisma Studio, not a platform like Retool.** Four rules keep it that way:

1. **Files are the truth.** The studio writes `model.json`, `xoong.hints.json`, `xoong.config.json`, HTML screens and CSS: the same files a person
   or an assistant writes. There is no studio-only state. Closing it loses nothing; editing a file by hand shows up in it at once.
2. **Every action is a command.** Each change in the studio shows the CLI command or library call that makes it (`xoong model add-field post
   title --type string --required`). The studio adds no ability the CLI and the MCP server lack. This keeps one implementation and makes
   every step reproducible and teachable.
3. **One set of operations, three front ends.** The CLI, the MCP server and the studio call the same library functions (`change_model`,
   `convert_api`, `mock_status`, `check`, `upgrade_preview`, and the generators). The studio's server is a thin local HTTP wrapper over the
   MCP server's tool functions.
4. **Built with xoong.** The studio is a xoong app over an OpenAPI document of its own local API. It is the largest proof of the framework, and
   its screens are what `xoong generate` produces plus a few custom ones.

## The flow

`npx xoong new my-app --studio` creates the folder, installs, starts `xoong dev --mock` and opens the studio in the browser.

| Step | What the person does | What runs underneath |
|---|---|---|
| **1. Start** | Pick a start: a template model (blog, shop, CRM, tickets), an OpenAPI file or URL, a Postman collection, a HAR, a proto, or a SQL dump | `xoong model` template, `xoong convert` (ADR-0018), `xoong model import` |
| **2. Data** | See entities as a map with references as lines (schema-tool's Map view); edit fields in a side panel (its Details view); "Add resource" scaffolds an entity with its CRUD operations | `change_model` with its preview of what a change touches; `xoong model`; findings inline with their fix as a button |
| **3. Try it** | The app runs next to the editor on the mock's real data; add, edit and delete rows; reset or reseed | `xoong mock` (ADR-0026), live reload (ADR-0021) |
| **4. Screens** | Pick which screens each entity gets (list, detail, form, dashboard tile); choose the shell and the theme; open any screen as HTML to edit | `xoong generate`, the theme builder, `xoong check` on every save |
| **5. Access** | Choose how people sign in (cookie, bearer, OAuth provider), mark routes that need it, map scopes to operations, then "view as" a scope set to see what `xo-can` hides | ADR-0023 and ADR-0024 configuration in hints and config |
| **6. Ship** | Choose per page: static, prerendered, rendered per request, cached; turn offline on; pick a deploy target; see the size budget and the benchmark of the app's own screens | `xoong build` with its options (ADR-0019 to ADR-0021, ADR-0025), deploy adapters, `build-report.json` |
| **7. Hand over** | Export the backend's half: OpenAPI, SQL per dialect, a Drizzle schema; run `check-backend` against the real backend when it exists | `xoong model`, `xoong add drizzle`, `xoong check-backend` |

After day one the studio stays useful for steps 2, 3, 5 and for upgrades: it shows `xoong upgrade`'s diff (ADR-0027) and the findings of
`xoong check` across the project.

## The assistant in the loop

The studio is where a person reviews what an assistant does, not a second assistant. An assistant connected through the MCP server makes its
changes as previews (`change_model`, `convert_api` and `upgrade_preview` already preview unless `apply` is true); the studio shows the same
previews as diffs with Apply and Discard. The person sees the model map change, the screens re-render on mock data, and `xoong check` stay
clean before anything is written. A prompt box in the studio is a later option, only as a client of the same MCP tools.

## Security

Local only: bound to `127.0.0.1`, a random token in the URL it opens, an `Origin` check on every request, writes limited to the project folder,
no network calls except the ones the person starts (a document URL, a deploy). The same rules as `xoong dev`'s host check.

## Phases

1. **Data and try** (steps 1 to 3): needs ADR-0018, ADR-0026 and live reload. The smallest studio that is already better than the CLI alone.
2. **Screens** (step 4): needs `xoong generate`.
3. **Access and ship** (steps 5 to 7): needs ADR-0019 to ADR-0025 and the deploy adapters.

Each phase is an ADR when it starts. The studio stays `experimental` in [stability.md](../stability.md) until phase 3.

## Risks

* **It grows into a low-code platform.** Rule 2 is the guard: a feature the CLI does not have is refused in the studio first.
* **A second UI to maintain.** Built with xoong and mostly generated, its maintenance is also the framework's own test.
* **People expect it in production.** Like the mock, it says "development only" and has no deploy-time part.

## Not proposed

A hosted studio, multi-user editing, a visual page builder with free positioning (screens stay HTML), and generating backend code.
