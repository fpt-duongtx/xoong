import { describe, it, expect } from 'vitest';
import { checkHtml } from '../src/check.js';
import { analyze } from '../src/openapi.js';

const table = { operations: {
  listUsers: { id: 'listUsers', method: 'GET', path: '/users', query: ['limit', 'offset', 'q'] },
  listAll: { id: 'listAll', method: 'GET', path: '/all' },
  listBad: { id: 'listBad', method: 'GET', path: '/bad', query: ['limit', 'offset'], export: 'listAll' },
  listGood: { id: 'listGood', method: 'GET', path: '/good', query: ['limit', 'offset'], export: 'exportUsers' },
  exportUsers: { id: 'exportUsers', method: 'GET', path: '/users/export', csv: true },
} };
const codes = (get, attrs = 'export') => checkHtml(`<xo-view get="${get}"><xo-table columns="name" ${attrs}></xo-table></xo-view>`, table).map((f) => f.code);

describe('xoong check: <xo-table export>', () => {
  it('accepts a list with limit and offset', () => expect(codes('listUsers')).toEqual([]));
  it('XO256: a list without limit/offset can only export the loaded page', () => {
    const f = checkHtml('<xo-view get="listAll"><xo-table columns="name" export></xo-table></xo-view>', table);
    expect(f.map((x) => x.code)).toEqual(['XO256']);
    expect(f[0].level).toBe('warn');
    expect(f[0].fix).toContain('limit and offset');
  });
  it('is silent without the export attribute', () => expect(codes('listAll', '')).toEqual([]));
  it('XO257: an export hint naming an operation that does not answer text/csv', () => expect(codes('listBad')).toEqual(['XO257']));
  it('accepts an export hint naming a text/csv operation', () => expect(codes('listGood')).toEqual([]));
});

describe('export hint while reading the document', () => {
  const doc = (csvType = 'text/csv') => ({
    openapi: '3.0.0', info: { title: 't', version: '1' },
    paths: {
      '/users': { get: { operationId: 'listUsers', responses: { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'array', items: { type: 'object', properties: { id: { type: 'integer' } } } } } } }, default: { description: 'e' } } } },
      '/users/export': { get: { operationId: 'exportUsers', responses: { 200: { description: 'ok', content: { [csvType]: { schema: { type: 'string' } } } }, default: { description: 'e' } } } },
    },
  });
  it('marks a CSV operation, carries the hint to the list and the page size, and does not warn about the missing JSON', () => {
    const a = analyze(doc(), { hints: { export: { pageSize: 500, listUsers: 'exportUsers' } } });
    expect(a.operations.exportUsers.csv).toBe(true);
    expect(a.operations.listUsers.export).toBe('exportUsers');
    expect(a.exportPageSize).toBe(500);
    expect(a.problems.filter((p) => ['XO120', 'XO171', 'XO257'].includes(p.code))).toEqual([]);
  });
  it('XO257: a hint that names an operation that is not CSV, a missing one, or a bad page size', () => {
    const a = analyze(doc('application/json'), { hints: { export: { pageSize: 0, listUsers: 'exportUsers', nope: 'exportUsers' } } });
    expect(a.problems.filter((p) => p.code === 'XO257').map((p) => p.where)).toEqual(['hints.export.pageSize', 'hints.export.listUsers', 'hints.export.nope']);
  });
});
