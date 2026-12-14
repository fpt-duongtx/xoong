// A small shop API as an OpenAPI document, built in code so each test can change it: two tables (Category, Product), one action, one report.
const json = (schema, example) => ({ 'application/json': { schema, ...(example !== undefined ? { example } : {}) } });
const ok = (schema, example) => ({ 200: { description: 'ok', content: json(schema, example) } });
const list = (name, example) => ok({ type: 'object', properties: { items: { type: 'array', items: { $ref: `#/components/schemas/${name}` } }, total: { type: 'integer' } } }, example);

export const shop = () => ({
  openapi: '3.0.3',
  info: { title: 'Shop', version: '1' },
  paths: {
    '/categories': {
      get: { operationId: 'listCategories', responses: list('Category', { items: [{ id: 1, name: 'Hats' }, { id: 2, name: 'Shoes' }], total: 2 }) },
      post: { operationId: 'createCategory', responses: { 201: { description: 'created' } } },
    },
    '/categories/{id}': {
      get: { operationId: 'getCategory', responses: ok({ $ref: '#/components/schemas/Category' }) },
      delete: { operationId: 'deleteCategory', responses: { 204: { description: 'deleted' } } },
    },
    '/products': {
      get: { operationId: 'listProducts', responses: list('Product') },
      post: { operationId: 'createProduct', responses: { 201: { description: 'created' } } },
    },
    '/products/{id}': {
      get: { operationId: 'getProduct', responses: ok({ $ref: '#/components/schemas/Product' }) },
      patch: { operationId: 'updateProduct', responses: ok({ $ref: '#/components/schemas/Product' }) },
      delete: { operationId: 'deleteProduct', responses: { 204: { description: 'deleted' } } },
    },
    '/products/{id}/archive': { post: { operationId: 'archiveProduct', responses: ok({ $ref: '#/components/schemas/Product' }) } },
    '/reports/sales': { get: { operationId: 'salesReport', responses: ok({ type: 'object', properties: { total: { type: 'number' }, days: { type: 'array', items: { type: 'integer' } } } }) } },
  },
  components: {
    schemas: {
      Category: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'integer' }, name: { type: 'string', maxLength: 40 } } },
      Product: {
        type: 'object', required: ['id', 'name', 'price'],
        properties: {
          id: { type: 'integer' }, name: { type: 'string' }, sku: { type: 'string' }, price: { type: 'number' },
          status: { type: 'string', enum: ['draft', 'active', 'archived'] }, categoryId: { type: 'integer' },
          tags: { type: 'array', items: { type: 'string' } }, createdAt: { type: 'string', format: 'date-time' }, unit_cost: { type: 'number' },
        },
      },
    },
  },
});
