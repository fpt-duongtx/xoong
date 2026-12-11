// @ts-check
/**
 * `xoong add drizzle` (ADR-0016): connects a project that has a data model to Drizzle, the way `sv add drizzle` does for Svelte.
 * xoong writes files into the project and says what to install; Drizzle (drizzle-kit) owns the migrations, so a database that already
 * has data keeps its rows. Nothing here installs a package, connects to a database or runs a migration.
 *
 * An add-on is a plain object of the shape of `DRIZZLE` below (databases, clients, what each needs), and `planDrizzle` is a pure function
 * that returns the files, scripts and packages. A library built on xoong passes its own table to add a database or a client.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { generateDrizzle } from './model-drizzle.js';
import { ModelError } from './model.js';

/** @typedef {'postgres' | 'mysql' | 'sqlite'} Database */

/**
 * @typedef {object} Client
 * @property {string} label
 * @property {string[]} dependencies   installed with `npm install`
 * @property {string[]} [types]        `@types/...` packages, installed with `-D` in a TypeScript project
 * @property {(ts: boolean) => string} code  `src/db/index`: the `db` of the project (the schema import path differs for TypeScript and JavaScript)
 * @property {string} url              the DATABASE_URL of an example
 * @property {string} [note]           what to know about this client
 * @property {Record<string, string>} [extraEnv]
 */

/** The databases and clients of the add-on. `docker` is the compose file of the database, for the ones that run as a server. */
export const DRIZZLE = {
  postgres: {
    kitDialect: 'postgresql',
    docker: { image: 'postgres:17', port: 5432, env: { POSTGRES_USER: 'root', POSTGRES_PASSWORD: 'mysecretpassword', POSTGRES_DB: 'local' }, data: '/var/lib/postgresql/data', url: 'postgres://root:mysecretpassword@localhost:5432/local' },
    clients: /** @type {Record<string, Client>} */ ({
      neon: {
        label: 'Neon (serverless driver over HTTP)',
        dependencies: ['drizzle-orm', '@neondatabase/serverless'],
        url: 'postgres://user:password@ep-example-123456.us-east-2.aws.neon.tech/neondb?sslmode=require',
        note: 'Use the direct (unpooled) connection string for migrations and the pooled one for the app: put the direct one in DATABASE_URL when you run db:migrate.',
        code: (ts) => `import { neon } from '@neondatabase/serverless';\nimport { drizzle } from 'drizzle-orm/neon-http';\nimport * as schema from '${schemaImport(ts)}';\n\nif (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');\nexport const db = drizzle(neon(process.env.DATABASE_URL), { schema });\n`,
      },
      'postgres-js': {
        label: 'postgres.js',
        dependencies: ['drizzle-orm', 'postgres'],
        url: 'postgres://user:password@localhost:5432/dbname',
        code: (ts) => `import postgres from 'postgres';\nimport { drizzle } from 'drizzle-orm/postgres-js';\nimport * as schema from '${schemaImport(ts)}';\n\nif (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');\nexport const db = drizzle(postgres(process.env.DATABASE_URL), { schema });\n`,
      },
      pg: {
        label: 'node-postgres (pg)',
        dependencies: ['drizzle-orm', 'pg'],
        types: ['@types/pg'],
        url: 'postgres://user:password@localhost:5432/dbname',
        code: (ts) => `import pg from 'pg';\nimport { drizzle } from 'drizzle-orm/node-postgres';\nimport * as schema from '${schemaImport(ts)}';\n\nif (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');\nexport const db = drizzle(new pg.Pool({ connectionString: process.env.DATABASE_URL }), { schema });\n`,
      },
    }),
  },
  mysql: {
    kitDialect: 'mysql',
    docker: { image: 'mysql:8.4', port: 3306, env: { MYSQL_ROOT_PASSWORD: 'mysecretpassword', MYSQL_DATABASE: 'local' }, data: '/var/lib/mysql', url: 'mysql://root:mysecretpassword@localhost:3306/local' },
    clients: /** @type {Record<string, Client>} */ ({
      mysql2: {
        label: 'mysql2 (also for PlanetScale: use its connection string and ssl)',
        dependencies: ['drizzle-orm', 'mysql2'],
        url: 'mysql://user:password@localhost:3306/dbname',
        note: 'MySQL 8 with the default caching_sha2_password needs TLS, or allowPublicKeyRetrieval, for a connection from drizzle-kit and mysql2; the docker-compose file of this add-on turns mysql_native_password on for a local server.',
        code: (ts) => `import mysql from 'mysql2/promise';\nimport { drizzle } from 'drizzle-orm/mysql2';\nimport * as schema from '${schemaImport(ts)}';\n\nif (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');\nexport const db = drizzle(mysql.createPool(process.env.DATABASE_URL), { schema, mode: 'default' });\n`,
      },
    }),
  },
  sqlite: {
    kitDialect: 'sqlite',
    docker: undefined,
    clients: /** @type {Record<string, Client>} */ ({
      'better-sqlite3': {
        label: 'better-sqlite3',
        dependencies: ['drizzle-orm', 'better-sqlite3'],
        types: ['@types/better-sqlite3'],
        url: 'local.db',
        code: (ts) => `import Database from 'better-sqlite3';\nimport { drizzle } from 'drizzle-orm/better-sqlite3';\nimport * as schema from '${schemaImport(ts)}';\n\nif (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');\nexport const db = drizzle(new Database(process.env.DATABASE_URL), { schema });\n`,
      },
      libsql: {
        label: 'libSQL (also for Turso)',
        dependencies: ['drizzle-orm', '@libsql/client'],
        url: 'file:local.db',
        extraEnv: { DATABASE_AUTH_TOKEN: '' },
        note: 'For Turso: DATABASE_URL is libsql://your-database.turso.io, set DATABASE_AUTH_TOKEN, and in drizzle.config use dialect "turso" with dbCredentials { url, authToken }.',
        code: (ts) => `import { createClient } from '@libsql/client';\nimport { drizzle } from 'drizzle-orm/libsql';\nimport * as schema from '${schemaImport(ts)}';\n\nif (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');\nexport const db = drizzle(createClient({ url: process.env.DATABASE_URL, authToken: process.env.DATABASE_AUTH_TOKEN }), { schema });\n`,
      },
    }),
  },
};

/** Where the schema is, as the code of `src/db/index` imports it. TypeScript projects usually resolve without the extension; plain JavaScript needs it. */
function schemaImport(/** @type {boolean} */ ts) { return ts ? '../../generated/schema.drizzle' : '../../generated/schema.drizzle.js'; }

/** The databases and the clients of each, for the command line and the prompts. */
export const DRIZZLE_DATABASES = /** @type {Database[]} */ (Object.keys(DRIZZLE));
export const DRIZZLE_CLIENTS = Object.fromEntries(Object.entries(DRIZZLE).map(([d, v]) => [d, Object.keys(v.clients)]));

/** A project is TypeScript when it has a tsconfig.json. */
export const usesTypeScript = (/** @type {string} */ dir) => existsSync(join(dir, 'tsconfig.json'));

/**
 * @typedef {object} Plan
 * @property {{ path: string, content: string }[]} files  files to write, relative to the project
 * @property {Record<string, string>} scripts              package.json scripts to add
 * @property {string[]} install                            the commands to run to install what the files import
 * @property {string[]} notes                              what to know
 * @property {string[]} env                                the environment variables the files read
 */

/**
 * What `xoong add drizzle` writes, with no side effect.
 * @param {import('./model.js').Model} model
 * @param {{ database: Database, client: string, docker?: boolean, ts?: boolean, modelFile?: string, table?: typeof DRIZZLE }} options
 * @returns {Plan}
 */
export function planDrizzle(model, { database, client, docker = false, ts = true, modelFile = 'model.json', table = DRIZZLE }) {
  const db = table[database];
  if (!db) throw new ModelError(`"${database}" is not a database of this add-on`, `Use one of ${Object.keys(table).join(', ')}.`);
  const c = db.clients[client];
  if (!c) throw new ModelError(`"${client}" is not a client for ${database}`, `Use one of ${Object.keys(db.clients).join(', ')}.`);
  if (docker && !db.docker) throw new ModelError(`docker is not an option for ${database}`, `${database} runs inside your app, with no server to start. Leave --docker out.`);
  const ext = ts ? 'ts' : 'js';
  const env = { DATABASE_URL: docker && db.docker ? db.docker.url : c.url, ...(c.extraEnv ?? {}) };
  /** @type {Plan['files']} */ const files = [
    { path: `generated/schema.drizzle.${ext}`, content: generateDrizzle(model, { dialect: database, ts }) },
    {
      path: `drizzle.config.${ext}`,
      content: `import { defineConfig } from 'drizzle-kit';\n\n// Reads .env when there is one (Node 20.12 or later), so db:migrate needs no extra tool.\ntry { process.loadEnvFile(); } catch { /* no .env: the variables come from the environment */ }\n\nif (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set (see .env.example)');\n\nexport default defineConfig({\n  schema: './generated/schema.drizzle.${ext}',\n  out: './drizzle',\n  dialect: '${db.kitDialect}',\n  dbCredentials: { url: process.env.DATABASE_URL },\n  strict: true,\n  verbose: true,\n});\n`,
    },
    { path: `src/db/index.${ext}`, content: c.code(ts) },
    { path: '.env.example', content: `${Object.entries(env).map(([k, v]) => `${k}="${v}"`).join('\n')}\n` },
  ];
  if (docker && db.docker) {
    const d = db.docker;
    const environment = Object.entries(d.env).map(([k, v]) => `      ${k}: ${v}`).join('\n');
    const command = database === 'mysql' ? '    command: --mysql-native-password=ON\n' : '';
    files.push({ path: 'docker-compose.yml', content: `services:\n  db:\n    image: ${d.image}\n    restart: unless-stopped\n${command}    ports:\n      - '${d.port}:${d.port}'\n    environment:\n${environment}\n    volumes:\n      - db-data:${d.data}\nvolumes:\n  db-data:\n` });
  }
  const dialect = database;
  const scripts = {
    'db:schema': `xoong model ${modelFile} --dialect ${dialect} --drizzle`,
    'db:generate': 'npm run db:schema && drizzle-kit generate',
    'db:migrate': 'drizzle-kit migrate',
    'db:push': 'npm run db:schema && drizzle-kit push',
    'db:studio': 'drizzle-kit studio',
  };
  const install = [
    `npm install ${c.dependencies.join(' ')}`,
    `npm install -D drizzle-kit${ts && c.types ? ` ${c.types.join(' ')}` : ''}`,
  ];
  const notes = [
    `drizzle-kit writes versioned SQL to ./drizzle: after a change of the model run \`npm run db:generate\`, read the SQL, then \`npm run db:migrate\`. A database with data keeps its rows (a new field becomes ALTER TABLE ... ADD COLUMN).`,
    'xoong does not run migrations and never connects to your database.',
    ...(c.note ? [c.note] : []),
    ...(docker ? ['docker compose up -d starts the local database; DATABASE_URL in .env.example points at it.'] : []),
  ];
  return { files, scripts, install, notes, env: Object.keys(env) };
}

/**
 * Writes a plan into a folder. A file that exists is not replaced unless `force`; the scripts are added to package.json only where the name is free; `.env` is added to .gitignore when there is one.
 * @param {string} dir
 * @param {Plan} plan
 * @param {{ dryRun?: boolean, force?: boolean }} [options]
 * @returns {Promise<{ written: string[], kept: string[], scripts: string[], keptScripts: string[], gitignore: boolean }>}
 */
export async function writePlan(dir, plan, { dryRun = false, force = false } = {}) {
  /** @type {string[]} */ const written = [];
  /** @type {string[]} */ const kept = [];
  for (const file of plan.files) {
    const target = join(dir, file.path);
    // The schema is made by xoong from the model, so it is always written again; the rest belongs to the project once written.
    const own = file.path.startsWith('generated/');
    if (existsSync(target) && !force && !own) { kept.push(file.path); continue; }
    written.push(file.path);
    if (!dryRun) { await mkdir(dirname(target), { recursive: true }); await writeFile(target, file.content); }
  }
  /** @type {string[]} */ const scripts = [];
  /** @type {string[]} */ const keptScripts = [];
  const pkgPath = join(dir, 'package.json');
  if (existsSync(pkgPath)) {
    const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
    pkg.scripts ??= {};
    for (const [name, command] of Object.entries(plan.scripts)) {
      if (pkg.scripts[name] === command) continue;
      if (pkg.scripts[name] && !force) keptScripts.push(name); else { pkg.scripts[name] = command; scripts.push(name); }
    }
    if (scripts.length && !dryRun) await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
  }
  let gitignore = false;
  const ignorePath = join(dir, '.gitignore');
  if (existsSync(ignorePath)) {
    const text = await readFile(ignorePath, 'utf8');
    if (!/^\.env\s*$/m.test(text)) { gitignore = true; if (!dryRun) await writeFile(ignorePath, `${text.replace(/\n*$/, '\n')}.env\n`); }
  }
  return { written, kept, scripts, keptScripts, gitignore };
}

/**
 * `xoong add widget <name>` (ADR-0022): a custom element that wraps a vanilla library, written from the pattern of docs/widgets.md.
 * The recipes below know the import and the options of Vevet's Marquee and SplitText, a chart and a map; any other name gets the plain
 * pattern with the places to fill in. Nothing is installed: the notes say what to install.
 */
export const WIDGETS = {
  marquee: {
    install: 'vevet', library: "import { Marquee } from 'vevet';",
    attrs: '{ speed: Number, gap: Number }',
    body: `    const marquee = new Marquee({ container: this, speed: this.speed || 1, gap: this.gap || 32 });
    this.signal.addEventListener('abort', () => marquee.destroy());`,
    note: 'Vevet Marquee (npm vevet v5): the content of the element scrolls. Check the option names against the Vevet version you install.',
  },
  'split-text': {
    install: 'vevet', library: "import { SplitText } from 'vevet';",
    attrs: '{ lines: Boolean, words: Boolean, letters: Boolean }',
    body: `    const split = new SplitText({ container: this, letters: this.letters, words: this.words || !this.lines && !this.letters, lines: this.lines });
    this.signal.addEventListener('abort', () => split.destroy());`,
    note: 'Vevet SplitText (npm vevet v5): wraps lines, words or letters in spans so CSS can animate them (pair it with xo-inview). Check the option names against the Vevet version you install.',
  },
  chart: {
    install: 'chart.js', library: "import { Chart } from 'chart.js/auto';",
    attrs: '{ type: String, src: String }',
    body: `    const canvas = this.appendChild(document.createElement('canvas'));
    const chart = new Chart(canvas, { type: this.type || 'line', data: { labels: [], datasets: [] } });
    this.signal.addEventListener('abort', () => chart.destroy());
    if (this.src) fetch(this.src, { signal: this.signal }).then((r) => r.json()).then((data) => { chart.data = data; chart.update(); });`,
    note: 'A Chart.js chart that loads its data from `src` (the fetch is cancelled when the element leaves). For a simple bar or line chart the built-in <xo-chart> needs no library.',
  },
  map: {
    install: 'maplibre-gl', library: "import maplibregl from 'maplibre-gl';\nimport 'maplibre-gl/dist/maplibre-gl.css';",
    attrs: '{ lat: Number, lng: Number, zoom: Number, mapStyle: String }',
    body: `    const map = new maplibregl.Map({ container: this, style: this.mapStyle || 'https://demotiles.maplibre.org/style.json', center: [this.lng, this.lat], zoom: this.zoom || 8 });
    this.signal.addEventListener('abort', () => map.remove());`,
    note: 'A MapLibre map. Give the element a height in CSS. `map-style` is the map style URL; set your own, the demo style is for trying.',
  },
};

/** Generic pattern for a name that is not a recipe. */
const PLAIN = { install: '', library: "// import { Thing } from 'the-library';", attrs: '{ speed: Number }', body: `    // const thing = new Thing({ container: this, speed: this.speed });
    // this.signal.addEventListener('abort', () => thing.destroy()); // or pass { signal: this.signal } where the library takes one`, note: 'The plain pattern: fill in the library.' };

/**
 * What `xoong add widget` writes, with no side effect.
 * @param {string} name  a recipe (`marquee`, `split-text`, `chart`, `map`) or any name; without a hyphen the tag is `app-<name>`
 * @returns {Plan}
 */
export function planWidget(name) {
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(name)) throw new ModelError(`"${name}" is not a usable name`, 'Use lower case letters, digits and hyphens: marquee, split-text, product-map.');
  const recipe = /** @type {Record<string, typeof PLAIN>} */ (WIDGETS)[name] ?? PLAIN;
  const tag = name.includes('-') && !(name in WIDGETS) ? name : `app-${name}`;
  const cls = tag.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join('');
  const body = recipe.body;
  const content = `// <${tag}>: a custom element around a vanilla library (docs/widgets.md). ${recipe.note}
import { XoElement, define } from '@xoong/core';
${recipe.library}

class ${cls} extends XoElement {
  static props = ${recipe.attrs};

  connected() {
    // Everything started here ends when the element leaves the page: this.signal aborts on disconnect.
${body}
  }
}
define('${tag}', ${cls});
`;
  return { files: [{ path: `src/widgets/${tag}.js`, content }], scripts: {}, install: recipe.install ? [`npm install ${recipe.install}`] : [], notes: [recipe.note, `Import it where you use it: import './widgets/${tag}.js'. Responsive options can come from CSS custom properties: see docs/widgets.md.`], env: [] };
}
