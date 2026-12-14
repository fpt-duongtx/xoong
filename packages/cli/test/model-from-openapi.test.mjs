import { describe, it, expect } from 'vitest';
import { modelFromOpenApi, documentFromJsonSchema } from '../src/model-from-openapi.js';
import { generateOpenApi } from '../src/model-generate.js';
import { validateModel } from '../src/model.js';
import { shop } from './mock/shop.mjs';

const codes = (r) => r.findings.map((f) => f.code);

describe('modelFromOpenApi', () => {
  it('makes a table of a schema with an id that a list and a record return, and says what it left out', () => {
    const r = modelFromOpenApi(shop());
    expect(r.model).toEqual({
      title: 'Shop',
      entities: {
        Category: { fields: { name: { type: 'string', maxLength: 40, required: true } } },
        Product: { fields: {
          name: { type: 'string', required: true }, sku: { type: 'string' }, price: { type: 'number', required: true },
          status: { type: 'string', enum: ['draft', 'active', 'archived'] }, categoryId: { type: 'ref', to: 'Category' },
          tags: { type: 'json' }, createdAt: { type: 'datetime' },
        } },
      },
    });
    expect(validateModel(r.model)).toEqual([]);
    expect(r.entities.map((e) => [e.name, e.path, e.writes])).toEqual([['Category', '/categories', ['create', 'delete']], ['Product', '/products', ['create', 'update', 'delete']]]);
    expect(r.statics.map((s) => `${s.method} ${s.path} ${s.from}`)).toEqual(['POST /products/{id}/archive sample', 'GET /reports/sales sample']);
    expect(codes(r).sort()).toEqual(['XO195', 'XO195', 'XO196']);
    expect(r.findings.find((f) => f.code === 'XO196').message).toMatch(/unit_cost/);
    expect(r.findings.find((f) => f.where === 'POST /products/{id}/archive').fix).toMatch(/"mock": \{ "archiveProduct"/); // an action of one record: the fix names the hint
    expect(r.findings.find((f) => f.where === 'GET /reports/sales').fix).toMatch(/Nothing to do/);
  });

  it('serves the paths of the document: what generateOpenApi writes for the model is the same collection and item paths', () => {
    const r = modelFromOpenApi(shop());
    const paths = Object.keys(generateOpenApi(r.model).paths);
    for (const e of r.entities) { expect(paths).toContain(e.path); expect(paths).toContain(`${e.path}/{id}`); }
  });

  it('turns a hint into a named write of the entity, which then changes the database', () => {
    const r = modelFromOpenApi(shop(), { mock: { archiveProduct: { set: { status: 'archived' } } } });
    expect(r.model.entities.Product.actions).toEqual({ archive: { set: { status: 'archived' } } });
    expect(r.statics.map((s) => s.path)).toEqual(['/reports/sales']);
    expect(r.findings.some((f) => f.where === 'POST /products/{id}/archive')).toBe(false);
    const wrong = modelFromOpenApi(shop(), { mock: { salesReport: { set: { a: 1 } } } });
    expect(wrong.findings.find((f) => f.where === 'GET /reports/sales').message).toMatch(/hint "salesReport" does not apply/);
    // a write that the model refuses leaves the entity out, with the reason, instead of failing the whole mock
    const refused = modelFromOpenApi(shop(), { mock: { archiveProduct: { set: { nope: 1 } } } });
    expect(Object.keys(refused.model.entities)).toEqual(['Category']);
    expect(refused.findings.find((f) => f.code === 'XO193').message).toMatch(/Product was left out/);
  });

  it('reads an id by x-xoong-id, by a hint, or by hints.idNames; a uuid id; a text id; and refuses a composite one', () => {
    const doc = (idProp, extra = {}) => {
      const d = shop();
      delete d.paths['/categories'];
      delete d.paths['/categories/{id}'];
      delete d.components.schemas.Category;
      delete d.components.schemas.Product.properties.categoryId;
      delete d.paths['/products/{id}/archive'];
      d.components.schemas.Product.properties = { [idProp]: { type: 'string', format: 'uuid' }, name: { type: 'string' } };
      d.components.schemas.Product.required = [];
      Object.assign(d.components.schemas.Product, extra);
      return d;
    };
    expect(modelFromOpenApi(doc('id')).model.entities.Product.id).toBe('uuid');
    expect(modelFromOpenApi(doc('productId', { 'x-xoong-id': 'productId' })).model.entities.Product.key).toBe('productId');
    expect(modelFromOpenApi(doc('gid'), { idNames: ['gid'] }).model.entities.Product.key).toBe('gid');
    const hinted = modelFromOpenApi(doc('pk'), { schemas: { Product: { id: 'pk' } } });
    expect(hinted.model.entities.Product.key).toBe('pk');
    expect(hinted.findings.some((f) => f.code === 'XO194' && /gives it when it creates/.test(f.message))).toBe(true); // the client sends a key
    const none = modelFromOpenApi(doc('code'));
    expect(Object.keys(none.model.entities)).toEqual([]);
    expect(none.findings.find((f) => f.code === 'XO193').message).toMatch(/no identity/);
    const composite = modelFromOpenApi(doc('a', { 'x-xoong-id': ['a', 'name'] }));
    expect(composite.findings.find((f) => f.code === 'XO193').message).toMatch(/composite/);
    const text = doc('id');
    delete text.components.schemas.Product.properties.id.format;
    expect(modelFromOpenApi(text).findings.find((f) => f.code === 'XO194').message).toMatch(/id is text/);
  });

  it('keeps a prefix, and leaves out a path that is not under it or is not a table name', () => {
    const d = shop();
    for (const p of Object.keys(d.paths)) { d.paths[`/v1${p}`] = d.paths[p]; delete d.paths[p]; }
    d.paths['/v2/other'] = { get: d.paths['/v1/products'].get };
    d.paths['/v2/other/{id}'] = d.paths['/v1/products/{id}'];
    d.paths['/v1/camelCase'] = d.paths['/v1/products'];
    d.paths['/v1/camelCase/{id}'] = d.paths['/v1/products/{id}'];
    const r = modelFromOpenApi(d);
    expect(r.basePath).toBe('/v1');
    expect(r.entities.map((e) => e.path)).toEqual(['/v1/categories', '/v1/products']);
    const left = r.findings.filter((f) => f.code === 'XO193').map((f) => f.message);
    expect(left.some((m) => /not under \/v1/.test(m))).toBe(true);
    expect(left.some((m) => /"camelCase" cannot be the name of a table/.test(m))).toBe(true);
  });

  it('reads a reference by x-xoong-ref, and a plain JSON Schema as a source', () => {
    const d = shop();
    d.components.schemas.Product.properties.parent = { type: 'integer', 'x-xoong-ref': 'Category' };
    expect(modelFromOpenApi(d).model.entities.Product.fields.parent).toEqual({ type: 'ref', to: 'Category' });
    const schema = { $defs: { Note: { type: 'object', required: ['id', 'text'], properties: { id: { type: 'integer' }, text: { type: 'string', maxLength: 100 } } }, Plain: { type: 'string' } } };
    expect(documentFromJsonSchema(schema).paths['/notes'].get.operationId).toBe('listNotes');
    const r = modelFromOpenApi(schema);
    expect(r.model.entities.Note.fields.text).toEqual({ type: 'string', maxLength: 100, required: true });
    expect(modelFromOpenApi({ definitions: { Note: schema.$defs.Note } }).model.entities.Note).toBeDefined(); // draft-07
    expect(() => modelFromOpenApi({ info: {} })).toThrow(/not OpenAPI 3/);
  });

  it('answers the example of an operation in the document before a sample, and a 204 with no body', () => {
    const d = shop();
    d.paths['/reports/sales'].get.responses[200].content['application/json'].example = { total: 99 };
    d.paths['/ping'] = { post: { responses: { 204: { description: 'ok' } } } };
    const r = modelFromOpenApi(d);
    expect(r.statics.find((s) => s.path === '/reports/sales')).toMatchObject({ from: 'example', body: { total: 99 } });
    expect(r.statics.find((s) => s.path === '/ping')).toMatchObject({ status: 204, from: 'none' });
  });
});
