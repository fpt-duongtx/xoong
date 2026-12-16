// The JSON Schema of one batch (ADR-0030): what `observe()` sends and what the endpoint accepts. Also in docs/observe.md as an OpenAPI schema.
const text = (max) => ({ type: 'string', maxLength: max });
const number = { type: 'number' };
const common = { t: { type: 'integer' }, view: text(64), release: text(64), route: text(200), user: text(200) };

/** @type {import('./index.js').Schema} */
export const schema = {
  type: 'array',
  minItems: 1,
  maxItems: 100,
  items: {
    oneOf: [
      { type: 'object', required: ['type', 'view', 't', 'name', 'value'], additionalProperties: false,
        properties: { type: { const: 'vital' }, ...common, name: { enum: ['LCP', 'INP', 'CLS', 'FCP', 'TTFB'] }, value: number } },
      { type: 'object', required: ['type', 'view', 't', 'message'], additionalProperties: false,
        properties: { type: { const: 'error' }, ...common, message: text(300), stack: text(1000), source: text(300) } },
      { type: 'object', required: ['type', 'view', 't', 'operation', 'status'], additionalProperties: false,
        properties: { type: { const: 'api' }, ...common, operation: text(100), method: text(10), path: text(300), status: { type: 'integer' }, code: text(100), problem: text(200), ms: { type: 'integer' } } },
    ],
  },
};
