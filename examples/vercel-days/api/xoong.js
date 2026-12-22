// The one Vercel Function of the site: renders /ngay/:date, answers /api/days/:date for the browser, redirects, sitemap and robots.
import { fileURLToPath } from 'node:url';
import { createSite } from '../site.js';

export default await createSite({
  dist: fileURLToPath(new URL('../dist', import.meta.url)),
  origin: process.env.SITE_ORIGIN,
  secret: process.env.XOONG_REVALIDATE_SECRET,
});
