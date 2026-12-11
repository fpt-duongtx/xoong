// @ts-check
/** Swagger 2.0 through the converter layer: the conversion itself stays in ../swagger2.js (analyze still calls it for a document it is handed directly). */
import { parse as parseYaml } from 'yaml';
import { swagger2ToOpenApi3 } from '../swagger2.js';

const parseAny = (/** @type {string} */ text) => { try { return JSON.parse(text); } catch { try { return parseYaml(text); } catch { return undefined; } } };

export const swagger2 = {
  name: 'swagger2',
  detect(/** @type {string} */ text, /** @type {string} */ filename = '') {
    if (/^\s*[{[]/.test(text) || /\.ya?ml$/i.test(filename) || /^\s*swagger\s*:/m.test(text)) return String(parseAny(text)?.swagger ?? '').startsWith('2');
    return false;
  },
  convert(/** @type {string} */ text) {
    const doc = parseAny(text);
    if (!doc || typeof doc !== 'object') throw new Error('not a Swagger 2.0 document');
    /** @type {any[]} */ const problems = [];
    if (doc.securityDefinitions) problems.push({ level: 'warn', code: 'XO184', where: 'securityDefinitions', message: 'the security definitions of the Swagger document are not converted', fix: 'Send credentials with configure({ headers: () => ({ Authorization: ... }) }) in the app' });
    return { document: swagger2ToOpenApi3(doc), problems };
  },
};
