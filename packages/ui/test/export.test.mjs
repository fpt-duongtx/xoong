import { describe, it, expect } from 'vitest';
import { csvField, toCsv, pick } from '../src/export.js';

describe('CSV encoder (RFC 4180)', () => {
  it('quotes a field with a comma, a quote or a line break, and doubles the quotes', () => {
    expect(csvField('plain')).toBe('plain');
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField('two\nlines')).toBe('"two\nlines"');
    expect(csvField('cr\rhere')).toBe('"cr\rhere"');
  });
  it('writes null and undefined as nothing, numbers and booleans as they are, objects as JSON', () => {
    expect(csvField(null)).toBe('');
    expect(csvField(undefined)).toBe('');
    expect(csvField(42)).toBe('42');
    expect(csvField(-5)).toBe('-5'); // a number is data, not a formula
    expect(csvField(false)).toBe('false');
    expect(csvField({ a: 1 })).toBe('"{""a"":1}"');
  });
  it('prefixes a text that a spreadsheet would run as a formula', () => {
    for (const bad of ['=SUM(A1)', '+1', '-1+2', '@cmd', '\tx']) expect(csvField(bad)).toBe(`'${bad}`);
    expect(csvField('=1,2')).toBe('"\'=1,2"');
    expect(csvField('a=b')).toBe('a=b');
  });
  it('joins rows with CRLF, header first, ends with CRLF, and takes dotted fields', () => {
    const text = toCsv([{ field: 'name', label: 'Name' }, { field: 'org.title', label: 'Organisation' }, { field: 'n', label: 'N' }], [{ name: 'Ada', org: { title: 'R&D, Lab' }, n: 3 }, { name: 'Bob' }]);
    expect(text).toBe('Name,Organisation,N\r\nAda,"R&D, Lab",3\r\nBob,,\r\n');
  });
  it('picks a dotted path and survives a missing branch', () => {
    expect(pick({ a: { b: 1 } }, 'a.b')).toBe(1);
    expect(pick({}, 'a.b')).toBeUndefined();
  });
});
