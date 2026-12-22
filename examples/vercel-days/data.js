// The data of the site: a JSON file read once per function instance. Swap this file for a query (Postgres, Neon): the rest does not change.
import { readFile } from 'node:fs/promises';

/** @type {Promise<Record<string, any>> | null} */
let days = null;
export const loadDays = () => (days ??= readFile(new URL('./data/days.json', import.meta.url), 'utf8').then(JSON.parse));

/** One day, or null. Only the day asked for leaves this function, never the bundle. */
export async function getDay(date) {
  return (await loadDays())[date] ?? null;
}
/** Every date, for the sitemap. */
export async function listDays() {
  return Object.values(await loadDays()).map((d) => ({ loc: `/ngay/${d.date}`, lastmod: d.updated }));
}
