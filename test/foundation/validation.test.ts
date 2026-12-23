import { describe, expect, it } from 'vitest';
import { ValidationError, checkJsonLimits, forbiddenAttributeWords, forbiddenOutwardWords, parseMoneyEs, sanitizeText, splitWords, v } from '../../src/platform/validation/index.ts';

describe('validation builders (§19.4)', () => {
  it('v.object is strict and reports paths and codes only', () => {
    const s = v.object({ name: v.string({ max: 10 }), age: v.optional(v.int({ min: 0, max: 120 })) });
    expect(s.parse({ name: ' Ana ' })).toEqual({ name: 'Ana' });
    expect(s.parse({ name: 'Ana', age: '' })).toEqual({ name: 'Ana' });
    expect(s.parse({ name: 'Ana', age: '42' })).toEqual({ name: 'Ana', age: 42 });
    const r = s.safeParse({ name: 'x'.repeat(11), extra: 1, age: 200 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues).toEqual([
      { path: 'extra', code: 'unknown_key' }, { path: 'name', code: 'too_long' }, { path: 'age', code: 'too_big' },
    ]);
    expect(() => s.parse({ name: 'secret-value', __proto__x: 1 })).toThrow(ValidationError);
    try { s.parse({ name: '' }); } catch (e) {
      expect(e).toBeInstanceOf(ValidationError);
      expect((e as ValidationError).httpStatus).toBe(400);
      expect(JSON.stringify((e as ValidationError).issues)).not.toContain('secret');
    }
    expect(s.safeParse(JSON.parse('{"name":"a","__proto__":{"admin":true}}')).ok).toBe(false);
  });

  it('strings are NFC-normalized, controls stripped, newlines only in long text, lengths bounded', () => {
    expect(v.string().parse('José')).toBe('José');
    expect(v.string().parse('a\u0000b‮c​d')).toBe('abcd');
    expect(v.string().parse('uno\ndos')).toBe('uno dos');
    expect(v.longText().parse('uno\r\ndos\u0007')).toBe('uno\ndos');
    expect(v.string({ pattern: /^[A-Z]+$/ }).safeParse('abc').ok).toBe(false);
    expect(v.string().safeParse('   ').ok).toBe(false);
    expect(v.string({ min: 0 }).parse('')).toBe('');
    expect(sanitizeText('x\ty')).toBe('xy');
  });

  it('money parses Bolivian formats into integer centavos within Bs 0 – 10 000 000', () => {
    expect(v.money().parse('1.250,50')).toEqual({ centavos: 125050 });
    expect(v.money().parse('Bs 1.250')).toEqual({ centavos: 125000 });
    expect(v.money().parse('1250')).toEqual({ centavos: 125000 });
    expect(v.money().parse('12,5')).toEqual({ centavos: 1250 });
    expect(v.money().parse('12.50')).toEqual({ centavos: 1250 });
    expect(v.money().parse('10.000.000')).toEqual({ centavos: 1_000_000_000 });
    for (const bad of ['10.000.001', '1,2,3', '1.25.0', '-5', '1e3', 'abc', '12,345', '1.2345']) expect(parseMoneyEs(bad), bad).toBeNull();
    expect(v.money().safeParse(1250).ok).toBe(false);
  });

  it('phone, crockford, share code, date, month, uuid, email, enum, boolean, array', () => {
    expect(v.phoneBo().parse('7000 0001')).toBe('+59170000001');
    expect(v.phoneBo().parse('+591 6123 4567')).toBe('+59161234567');
    expect(v.phoneBo().safeParse('+59150000001').ok).toBe(false);
    expect(v.phoneBo().safeParse('+5917000000').ok).toBe(false);
    expect(v.crockford(4).parse('7kq2')).toBe('7KQ2');
    expect(v.crockford(4).safeParse('7KQU').ok).toBe(false);
    expect(v.shareCode().parse('k7m2 9qxd')).toBe('K7M2-9QXD');
    expect(v.date().parse('2026-10-12')).toBe('2026-10-12');
    expect(v.date().safeParse('2026-02-30').ok).toBe(false);
    expect(v.month().parse('2026-05')).toBe('2026-05');
    expect(v.month().safeParse('2026-13').ok).toBe(false);
    expect(v.uuid().parse('0192F0AA-0000-7000-8000-000000000001')).toBe('0192f0aa-0000-7000-8000-000000000001');
    expect(v.email().parse('Ana.P@BancoA.example')).toBe('ana.p@bancoa.example');
    expect(v.enumOf(['a', 'b'] as const).safeParse('c').ok).toBe(false);
    expect(v.boolean().parse('on')).toBe(true);
    expect(v.array(v.int({ min: 0, max: 9 }), { max: 2 }).safeParse([1, 2, 3]).ok).toBe(false);
  });

  it('relativePath prevents open redirects', () => {
    const next = v.relativePath(/^\/s\/[A-Za-z0-9\/_-]*$/);
    expect(next.parse('/s/inicio')).toBe('/s/inicio');
    for (const bad of ['//evil.example/s/', 'https://evil.example', '/\\evil', '/s/../c/inicio', '/c/inicio', 's/inicio', '/s/a\nb']) {
      expect(next.safeParse(bad).ok, bad).toBe(false);
    }
  });

  it('JSON limits: depth ≤ 10 and arrays ≤ 1 000 items', () => {
    let deep: unknown = 1;
    for (let i = 0; i < 10; i++) deep = { a: deep };
    expect(() => checkJsonLimits(deep)).not.toThrow();
    expect(() => checkJsonLimits({ a: deep })).toThrow(ValidationError);
    expect(() => checkJsonLimits(new Array(1001).fill(0))).toThrow(ValidationError);
    expect(() => checkJsonLimits(new Array(1000).fill(0))).not.toThrow();
  });

  it('forbidden-word checks are word based (§4.1, §20.6)', () => {
    expect(splitWords('templateId_ubicación')).toEqual(['template', 'Id', 'ubicacion']);
    expect(forbiddenAttributeWords('template_id latest trace grace years_operating downgraded')).toEqual([]);
    expect(forbiddenAttributeWords('política ubicación etnia gps')).toEqual(['politica', 'ubicacion', 'etnia', 'gps']);
    expect(forbiddenAttributeWords('home_lat')).toEqual(['lat']);
    expect(forbiddenOutwardWords('creditScore riskRating years_operating')).toEqual(['Score', 'Rating']);
  });
});
