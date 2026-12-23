// @ts-check
/**
 * What `xoong` accepts, described once: every command, its positional arguments, its options (with defaults) and the exit codes.
 * Three things are made from this one table, so none of them can drift from what the code accepts:
 *   - `xoong --help` (`helpText()` below),
 *   - the parser's table of commands and options (`COMMANDS` in args.js),
 *   - the "Command line" page of the documentation site (tools/site/tooling-pages.mjs).
 * A new command or option is added here, and nowhere else, in order to exist; cli.js then has to handle it.
 */

/**
 * @typedef {object} Option
 * @property {string} flag          the option as typed: `--out`
 * @property {string} [value]       how its value is written in the usage line (`.xoong`, `<url>`); absent for a flag that takes no value
 * @property {string} [default]     what is used when the option is not given (absent: nothing is used)
 * @property {boolean} [required]   the command shows the help instead of running without it
 * @property {boolean} [repeatable] may be given several times; every occurrence counts
 * @property {string[]} [choices]   the only values it accepts
 * @property {string} doc           what it does, in one sentence (the documentation site shows it)
 */

/**
 * @typedef {object} Command
 * @property {string} name          `check`, or `i18n extract` for a sub-command
 * @property {string} [args]        the positional arguments as written in the usage line (`<file|folder>...`)
 * @property {number | '+'} count   how many positional arguments: a number, or '+' for one or more
 * @property {string} summary       what it does, in a few words (the help prints it after the options)
 * @property {Option[]} options     values first, then flags: the order of the usage line
 */

const SPEC = '<openapi.json|yaml|url>';
const ANY_SPEC = '<description>';
const FORMATS = ['postman', 'har', 'proto', 'swagger2'];
/** @type {Option[]} the options of every command that reads a description in another format (ADR-0018) */
const CONVERT_OPTIONS = [
  { flag: '--format', value: 'name', choices: FORMATS, doc: 'The format of the description, when it is not found by its content or its file name: postman, har, proto or swagger2.' },
  { flag: '--origin', value: '<origin>', default: 'the most common one', doc: 'For a HAR file: the origin (https://api.example.com) whose requests are described. Requests to other origins are left out.' },
  { flag: '--proto-path', value: '<folder>', repeatable: true, doc: 'For a .proto file: a folder where its imported files are looked for (the folder of the file itself is always searched).' },
];
const OPERATIONS = '.xoong/operations.json';

/** @type {Command[]} */
export const USAGE = [
  {
    name: 'sync', args: SPEC, count: 1, summary: 'generate operations.json and api.d.ts from an OpenAPI document, or from a Postman collection, a HAR file or a .proto file (converted first)',
    options: [
      { flag: '--out', value: '.xoong', default: '.xoong', doc: 'The folder for the generated files (created when it is missing).' },
      { flag: '--hints', value: 'hints.json', doc: 'A hints file (xoong.hints.json). It is never looked for on its own: pass it on every run.' },
      ...CONVERT_OPTIONS,
    ],
  },
  {
    name: 'convert', args: '<description>', count: 1, summary: 'turn a Postman collection, a HAR file, a .proto file with google.api.http or a Swagger 2 document into an OpenAPI 3.1 file',
    options: [
      { flag: '--out', value: 'openapi.json', default: 'openapi.json', doc: 'The OpenAPI file to write (JSON, or YAML when the name ends in .yaml or .yml).' },
      ...CONVERT_OPTIONS,
    ],
  },
  {
    name: 'mock', args: '<description>', count: 1, summary: 'run a development backend with a real database (SQLite) made from any API document, filled with its examples and generated rows',
    options: [
      { flag: '--port', value: '8787', default: '8787', doc: 'The port, on 127.0.0.1 only.' },
      { flag: '--db', value: '.xoong/mock.db', default: '.xoong/mock.db', doc: 'The SQLite file (created when missing; edit or delete it as you like), or :memory:. The inferred model is written next to it as mock.model.json.' },
      { flag: '--reset', doc: 'Delete the database first and make it again: the model is inferred again and the tables are filled again.' },
      { flag: '--rows', value: '10', default: '10', doc: 'How many rows a table has at least: the examples of the document count, generated rows fill up to it. Without the option, a table that has examples keeps only those.' },
      { flag: '--seed', value: '1', default: '1', doc: 'The seed of the generated values: the same seed gives the same rows.' },
      { flag: '--hints', value: 'hints.json', doc: 'A hints file. Its "mock" key turns an operation that is not a table\'s into a named write of one record: { "mock": { "disableUser": { "set": { "status": "disabled" } } } }.' },
      { flag: '--export-model', value: 'model.json', doc: 'Write the inferred model as the project\'s own (see xoong model) and stop; nothing is started. From then on the model is yours.' },
      { flag: '--force', doc: 'With --export-model: replace the file when it exists.' },
      ...CONVERT_OPTIONS,
    ],
  },
  {
    name: 'doctor', args: SPEC, count: 1, summary: 'audit the OpenAPI document (or the converted description) for xoong',
    options: [
      { flag: '--hints', value: 'hints.json', doc: 'The same hints file you give to sync, so the audit sees what sync sees.' },
      ...CONVERT_OPTIONS,
      { flag: '--all', doc: 'Print every warning. By default each warning code shows its first five and counts the rest.' },
    ],
  },
  {
    name: 'new', args: '<folder>', count: 1, summary: 'create a project with a first screen',
    options: [
      { flag: '--spec', value: SPEC, required: true, doc: 'The OpenAPI document the project is made from (a file or a URL). It is copied into the project.' },
      { flag: '--title', value: '"My app"', default: 'the title of the OpenAPI document', doc: 'The heading of the first screen.' },
      { flag: '--link', value: '<xoong checkout>', doc: 'A checkout of the xoong repository: the project then uses its packages by path instead of from npm.' },
    ],
  },
  {
    name: 'generate', args: SPEC, count: 1, summary: 'write list, detail, new and edit screens for each resource of the document, and the router (ADR-0028)',
    options: [
      { flag: '--hints', value: 'hints.json', doc: 'The same hints file you give to sync.' },
      { flag: '--only', value: 'users', repeatable: true, doc: 'Generate only this resource (the last word of its collection path). Give it once per resource.' },
      { flag: '--dry', doc: 'Print the plan and write nothing.' },
      { flag: '--force', doc: 'Overwrite screens that exist. Without it an existing file is never changed (index.html only gets the missing routes and links).' },
      ...CONVERT_OPTIONS,
    ],
  },
  {
    name: 'check', args: '<file|folder>...', count: '+', summary: 'check HTML screens',
    options: [
      { flag: '--operations', value: OPERATIONS, default: OPERATIONS, doc: 'The operations table that sync wrote.' },
      { flag: '--format', value: 'text|json', default: 'text', choices: ['text', 'json'], doc: 'text prints one finding with its fix per line; json prints the list of findings, for tools.' },
      { flag: '--exclude', value: 'glob', repeatable: true, doc: 'Skip the files and folders that match (paths relative to the current folder). It adds to check.exclude of xoong.config.json.' },
    ],
  },
  {
    name: 'upgrade', args: '', count: 0, summary: 'apply the codemods of the breaking changes between your version and this one (a dry run unless --write)',
    options: [
      { flag: '--from', value: '0.0.60', default: 'the version in the lockfile', doc: 'The version you upgrade from. The lockfile already names the new one after `npm update`, so run `npx @xoong/cli@next upgrade` before updating, or pass the old version here.' },
      { flag: '--to', value: '0.0.66', default: 'the version of this CLI', doc: 'Stop at this version: codemods of later versions are not run.' },
      { flag: '--write', doc: 'Write the changes. Without it nothing changes and the diff is printed. Refused on a git tree with uncommitted changes unless --force.' },
      { flag: '--force', doc: 'With --write, run on a git tree with uncommitted changes.' },
      { flag: '--operations', value: OPERATIONS, default: OPERATIONS, doc: 'The operations table; when it exists the changed files are checked like `xoong check` does.' },
    ],
  },
  {
    name: 'check-backend', args: '<base-url>', count: 1, summary: 'ask a running backend if it follows docs/backend-contract.md (GET requests only)',
    options: [
      { flag: '--operations', value: OPERATIONS, default: OPERATIONS, doc: 'The operations table that sync wrote.' },
      { flag: '--header', value: '"Authorization: Bearer x"', repeatable: true, doc: 'A header sent with every request, for a backend that needs credentials.' },
      { flag: '--stream', value: '/api/events', doc: 'The live endpoint (what configure({ streamUrl }) is set to). It is opened and its first event is checked.' },
      { flag: '--format', value: 'text|json', default: 'text', choices: ['text', 'json'], doc: 'text prints each finding with its fix; json prints the list, for tools.' },
    ],
  },
  {
    name: 'backend', args: '<model.json>', count: 1, summary: 'run a development backend (SQLite) made from the data model',
    options: [
      { flag: '--port', value: '8787', default: '8787', doc: 'The port, on 127.0.0.1 only.' },
      { flag: '--db', value: '.xoong/dev.db', default: '.xoong/dev.db', doc: 'The SQLite file (created when missing), or :memory: for data that is gone when the command stops.' },
      { flag: '--reset', doc: 'Delete the database first and make it again from the model. The backend adds a new simple column by itself and does not migrate the rest, so use it when it says it cannot.' },
    ],
  },
  {
    name: 'model', args: '<model.json>', count: 1, summary: 'make the OpenAPI document and the SQL from a data model',
    options: [
      { flag: '--dialect', value: 'sqlite|postgres|mysql', default: 'sqlite', choices: ['sqlite', 'postgres', 'mysql'], doc: 'The database the SQL is written for. The OpenAPI document is the same for all of them.' },
      { flag: '--out', value: 'generated', default: 'generated', doc: 'The folder for openapi.json and schema.<dialect>.sql (created when it is missing). Nothing outside it is touched.' },
      { flag: '--drizzle', doc: 'Also write schema.drizzle.ts (schema.drizzle.js without a tsconfig.json): the schema for Drizzle, in the dialect given. drizzle-kit makes the migrations from it (xoong add drizzle).' },
    ],
  },
  {
    name: 'add drizzle', count: 0, summary: 'connect the model to Drizzle: config, schema, db client, scripts (installs nothing)',
    options: [
      { flag: '--model', value: 'model.json', default: 'model.json', doc: 'The model file.' },
      { flag: '--database', value: 'postgres|mysql|sqlite', choices: ['postgres', 'mysql', 'sqlite'], doc: 'The database. Asked for when it is missing and there is a terminal.' },
      { flag: '--client', value: 'neon', choices: ['neon', 'postgres-js', 'pg', 'mysql2', 'better-sqlite3', 'libsql'], doc: 'The driver. postgres: neon, postgres-js or pg; mysql: mysql2; sqlite: better-sqlite3 or libsql (Turso).' },
      { flag: '--docker', doc: 'Also write a docker-compose.yml for a local database (postgres and mysql only).' },
      { flag: '--language', value: 'ts|js', choices: ['ts', 'js'], doc: 'The language of the files it writes. Default: TypeScript when there is a tsconfig.json, JavaScript otherwise.' },
      { flag: '--dry-run', doc: 'Print what it would write, and write nothing.' },
      { flag: '--force', doc: 'Replace files and package.json scripts that exist.' },
    ],
  },
  {
    name: 'add widget', args: '<name>', count: 1, summary: 'write a custom element that wraps a vanilla library: marquee, split-text, chart, map, or any name (installs nothing)',
    options: [
      { flag: '--dry-run', doc: 'Print what it would write, and write nothing.' },
      { flag: '--force', doc: 'Replace the file when it exists.' },
    ],
  },
  {
    name: 'model import', args: '<schema.sql>', count: 1, summary: 'read the data model of an existing database from its SQL (no connection)',
    options: [
      { flag: '--out', value: 'model.json', default: 'model.json', doc: 'The model file to write. It is not replaced when it exists, unless --force.' },
      { flag: '--force', doc: 'Replace the model file when it exists.' },
    ],
  },
  {
    name: 'model add-entity', args: '<model.json> <Entity>', count: 2, summary: 'add an entity with its first fields',
    options: [
      { flag: '--field', value: 'name:string', repeatable: true, doc: 'A field of the entity as name:type (string, integer, number, boolean, date, datetime, json), or authorId:ref:User for a reference to another entity. Give it once for each field; refine one afterwards with add-field.' },
      { flag: '--id', value: 'uuid', choices: ['integer', 'uuid'], default: 'integer', doc: 'The kind of id of the entity: integer (made by the database) or uuid.' },
      { flag: '--table', value: 'site_theme', doc: 'The name of the table, when it is not the plural of the entity name (site_theme for SiteTheme). It is also the path of the API (/site-theme). Lower case letters, digits and underscores.' },
      { flag: '--unique', value: 'module,slug', repeatable: true, doc: 'Two or more fields, separated by commas, that are unique together (no two records have the same values in all of them). Give it once for each constraint; one field is unique with --unique on add-field.' },
      { flag: '--key', value: 'slug', doc: 'Instead of an id: the field, or the fields separated by commas (articleId,tag), that are the primary key. The entity then has no id column; the API names the record by the key and the document says so with x-xoong-id.' },
      { flag: '--dry-run', doc: 'Print what the change does and touches, and do not write the file.' },
    ],
  },
  {
    name: 'model rename-entity', args: '<model.json> <Entity> <NewName>', count: 3, summary: 'rename an entity (its table and operations follow)',
    options: [
      { flag: '--dry-run', doc: 'Print what the change does and touches, and do not write the file.' },
    ],
  },
  {
    name: 'model remove-entity', args: '<model.json> <Entity>', count: 2, summary: 'remove an entity',
    options: [
      { flag: '--dry-run', doc: 'Print what the change does and touches, and do not write the file.' },
    ],
  },
  {
    name: 'model add-field', args: '<model.json> <Entity.field>', count: 2, summary: 'add a field to an entity',
    options: [
      { flag: '--type', value: 'string', required: true, doc: 'The type: string, integer, number, boolean, date, datetime, json or ref (the id of a record of another entity: give --to).' },
      { flag: '--to', value: 'User', doc: 'For a ref field: the entity it points at.' },
      { flag: '--on-delete', value: 'cascade', choices: ['restrict', 'cascade', 'set null'], default: 'restrict', doc: 'For a ref field: what happens to this record when the one it points at is deleted.' },
      { flag: '--max-length', value: '60', doc: 'The longest text of a string field.' },
      { flag: '--enum', value: 'admin,member', doc: 'The only values of a string field, separated by commas.' },
      { flag: '--default', value: 'member', doc: 'The value when none is given, read as the type of the field.' },
      { flag: '--format', value: 'email', doc: 'email or uri, for a string field.' },
      { flag: '--required', doc: 'The field must have a value.' },
      { flag: '--unique', doc: 'No two records have the same value (a string needs --max-length).' },
      { flag: '--dry-run', doc: 'Print what the change does and touches, and do not write the file.' },
    ],
  },
  {
    name: 'model change-field', args: '<model.json> <Entity.field>', count: 2, summary: 'change properties of a field',
    options: [
      { flag: '--set', value: 'maxLength=80', repeatable: true, doc: 'A property and its value; the value is JSON when it can be (true, 5, ["a","b"]), text otherwise.' },
      { flag: '--unset', value: 'required', repeatable: true, doc: 'A property to remove.' },
      { flag: '--dry-run', doc: 'Print what the change does and touches, and do not write the file.' },
    ],
  },
  {
    name: 'model rename-field', args: '<model.json> <Entity.field> <new-name>', count: 3, summary: 'rename a field in place',
    options: [
      { flag: '--dry-run', doc: 'Print what the change does and touches, and do not write the file.' },
    ],
  },
  {
    name: 'model remove-field', args: '<model.json> <Entity.field>', count: 2, summary: 'remove a field',
    options: [
      { flag: '--dry-run', doc: 'Print what the change does and touches, and do not write the file.' },
    ],
  },
  {
    name: 'render', args: '<page.html>', count: 1, summary: 'prerender a page (a route, with --url) with its data (needs @xoong/ssr)',
    options: [
      { flag: '--api', value: '<url>', required: true, doc: 'The base URL of the API the page reads its data from.' },
      { flag: '--url', value: '/users/7', doc: 'Render the route of this URL, for a page with an <xo-router>.' },
      { flag: '--pattern', value: '/products/:id', doc: 'The path pattern of the page: p-id=":id" takes its value from the URL.' },
      { flag: '--routes', value: 'routes.json', doc: 'Render the page for every URL in this JSON list. --out is then a folder: /products/7 is written to products/7/index.html.' },
      { flag: '--from-operation', value: 'listProducts', doc: 'Ask the API for the values (a list operation) instead of writing --routes by hand. Needs --pattern; --param names the field (default id).' },
      { flag: '--param', value: 'id', doc: 'With --from-operation: the field of each row that fills the :name of --pattern.' },
      { flag: '--operations', value: OPERATIONS, default: OPERATIONS, doc: 'The operations table that sync wrote.' },
      { flag: '--out', value: 'file', doc: 'Write the HTML to this file (its folders are created). Without it the HTML goes to standard output.' },
    ],
  },
  {
    name: 'build', count: 0, summary: 'static output for strict-CSP hosting (no import map, no inline code)',
    options: [
      { flag: '--root', value: '.', default: '.', doc: 'The folder with the pages. Every .html file under it is a page.' },
      { flag: '--out', value: 'dist', default: 'dist', doc: 'The output folder. It is never read as input, even when it sits inside the root.' },
      { flag: '--base', value: '/admin', doc: 'The URL path the app is served under. Root-absolute URLs get this prefix. By default the app is served at /.' },
      { flag: '--include', value: 'path', repeatable: true, doc: 'A file or folder (relative to the root) to publish although no page names it: data fetched from JavaScript, images named in code.' },
      { flag: '--exclude', value: 'glob', repeatable: true, doc: 'Keep matching .html files out of the start list (partials, drafts). A file that a page references is still published.' },
      { flag: '--inline-scripts', value: 'remove|error', default: 'remove', choices: ['remove', 'error'], doc: 'Inline JavaScript is removed, because script-src \'self\' blocks it. error does the same and makes the build exit 1. JSON and JSON-LD scripts stay.' },
      { flag: '--no-preload', doc: 'Do not add <link rel="modulepreload"> to the pages.' },
      { flag: '--minify', doc: 'Minify the scripts and stylesheets (and JSON) with the esbuild your project has installed; the output stays strict-CSP and the imports are rewritten as usual. Without esbuild installed the build warns and writes the files as they are.' },
      { flag: '--bundle', doc: 'Bundle scripts into CSP-clean ESM with the esbuild your project has installed. Static imports go into the entry; a dynamic import() stays its own chunk. Without esbuild the build warns and copies every module. CSS stays separate.' },
      { flag: '--offline', doc: 'Write sw.js, a service worker that keeps the app shell (every file of the output, versioned by their content) and the last answer of every GET operation, so the app opens and shows what it last saw without a network. Also `"build": { "offline": true }`. See @xoong/offline.' },
      { flag: '--target', value: 'host', choices: ['static', 'node', 'bun', 'deno', 'cloudflare', 'vercel'], doc: 'Also write what a host needs to run the build: static (_headers and _redirects inside the output folder), node or bun (server.mjs), deno (server.ts), cloudflare (worker.js and wrangler.toml) or vercel (api/xoong.js and vercel.json), next to the output folder. Also `"deploy": { "target": "cloudflare", "proxy": { "/api": "https://api.example.com" }, "headers": {}, "render": {} }` in xoong.config.json. A localhost proxy target, and render on a host that cannot run it, are refused. See docs/deploying.md.' },
      { flag: '--budget', value: 'KB', doc: 'Print the first load of every page (HTML, stylesheets, scripts and their static imports, gzip, no images or data) and exit 1 when one is above this many KB. Also `"build": { "budget": 120 }` in xoong.config.json. build-report.json always lists the sizes.' },
    ],
  },
  {
    name: 'i18n extract', args: '<html|js files or folders>...', count: '+', summary: 'list xo-t keys with their source text',
    options: [
      { flag: '--out', value: 'catalogs/en.json', doc: 'Write the catalog to this file (its folders are created). Without it the JSON goes to standard output.' },
    ],
  },
  {
    name: 'i18n check', args: '<catalog.json>', count: 1, summary: 'missing keys, wrong placeholders, invalid messages',
    options: [
      { flag: '--source', value: '<en.json>', required: true, doc: 'The source-language catalog, the file that i18n extract wrote. The translation is checked against it.' },
    ],
  },
  {
    name: 'dev', count: 0, summary: 'serve the app (static, proxy, .ts)',
    options: [
      { flag: '--root', value: '.', default: '.', doc: 'The folder to serve. xoong.config.json is read from it.' },
      { flag: '--base', value: '/admin', doc: 'The URL path the app is served under, the same value as build --base. The import map and root-absolute asset URLs are prefixed, and a request that still carries the prefix is served from the root. X-Forwarded-Prefix overrides it when the header is a safe path.' },
      { flag: '--port', value: '5173', default: '5173', doc: 'The port, a number from 0 to 65535 (0 lets the system pick one). The server listens on 127.0.0.1 only.' },
      { flag: '--proxy', value: '/api=http://localhost:8080', repeatable: true, doc: 'Forward the requests under a prefix to a backend, written /prefix=http://host:port. It adds to proxy of xoong.config.json; for the same prefix the flag wins.' },
      { flag: '--spa', doc: 'Answer every path without a file extension with index.html, for an app with an <xo-router>.' },
      { flag: '--model', value: 'model.json', doc: 'Start from a data model (also "model" in xoong.config.json): write generated/openapi.json and run sync, run the development backend (see xoong backend), proxy /api to it, and write everything again and restart the backend when the model file changes. A change that is not valid is printed and the last good model keeps running.' },
      { flag: '--backend-port', value: '8787', default: '8787', doc: 'With --model: the port of the development backend (also "backendPort" in xoong.config.json).' },
      { flag: '--db', value: '.xoong/dev.db', default: '.xoong/dev.db', doc: 'With --model: the SQLite file of the development backend, or :memory:. With --mock the default is .xoong/mock.db.' },
      { flag: '--no-reload', doc: 'No live reload. By default pages get a small module that follows /_xoong/reload (server-sent events): a changed .css file is swapped in place, any other change reloads the page, and a model that does not apply is shown as an overlay. `"reload": { "ignore": ["data/**"] }` in xoong.config.json skips those globs (a file store). `xoong build` never writes it.' },
      { flag: '--reset', doc: 'With --model or --mock: delete the database first and make it again.' },
      { flag: '--mock', doc: 'Run xoong mock on the document named by "spec" in xoong.config.json in place of a backend: /api goes to it, and it restarts when the document changes. Without it, "spec" is only followed: the document is synced again when it changes.' },
    ],
  },
];

/** Options that belong to no command. */
export const GLOBAL_OPTIONS = [
  { flag: '--version', alias: '-v', summary: 'print the version' },
  { flag: '--help', alias: '-h', summary: 'print the help (anywhere on the line; `xoong help` too). Nothing else is done.' },
];

/** What the exit code of `xoong` says. */
export const EXIT_CODES = [
  { code: 0, text: 'done' },
  { code: 1, text: 'findings or a failure (also a refused option)' },
  { code: 2, text: 'unknown command or a missing argument' },
];

/** One option as the usage line writes it: `[--out dist]`, `--spec <url>` (required), `[--exclude glob]...` (repeatable). */
export const optionUsage = (/** @type {Option} */ o) => {
  const text = o.value === undefined ? o.flag : `${o.flag} ${o.value}`;
  return o.required ? text : `[${text}]${o.repeatable ? '...' : ''}`;
};

/** The usage line of a command, as the help prints it before the summary. */
export const commandUsage = (/** @type {Command} */ c) => [c.name, c.args, ...c.options.map(optionUsage)].filter(Boolean).join(' ');

/** The text of `xoong --help`. */
export function helpText() {
  const lines = USAGE.map((c) => `  ${commandUsage(c)}   ${c.summary}`);
  const version = GLOBAL_OPTIONS.find((o) => o.flag === '--version');
  if (version) lines.push(`  ${version.flag}   ${version.summary}`);
  return `xoong <command>\n\n${lines.join('\n')}\n\nOptions that do not exist are refused. Exit code: ${EXIT_CODES.map((e) => `${e.code} ${e.text}`).join(', ')}.\n`;
}
