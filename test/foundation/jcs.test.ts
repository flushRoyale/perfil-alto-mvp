import { describe, expect, it } from 'vitest';
import { canonicalize, jcs } from '../../src/platform/crypto/jcs.ts';
import { NonCanonicalNumberError } from '../../src/contracts/errors.ts';

describe('JCS subset (§5.8, RFC 8785)', () => {
  it('RFC 8785 §3.2.3 property sorting by UTF-16 code units', () => {
    const input = JSON.parse('{"\\u20ac":"Euro Sign","\\r":"Carriage Return","\\ufb33":"Hebrew Letter Dalet With Dagesh","1":"One","\\ud83d\\ude00":"Emoji: Grinning Face","\\u0080":"Control","\\u00f6":"Latin Small Letter O With Diaeresis"}');
    expect(canonicalize(input)).toBe('{"\\r":"Carriage Return","1":"One","\u0080":"Control","\u00f6":"Latin Small Letter O With Diaeresis","\u20ac":"Euro Sign","\ud83d\ude00":"Emoji: Grinning Face","\ufb33":"Hebrew Letter Dalet With Dagesh"}');
  });

  it('RFC 8785 §3.2.2.2 string escaping', () => {
    const input = JSON.parse('{"string":"\\u20ac$\\u000F\\u000aA\'\\u0042\\u0022\\u005c\\\\\\"\\/"}');
    expect(canonicalize(input)).toBe('{"string":"€$\\u000f\\nA\'B\\"\\\\\\\\\\"/"}');
  });

  it('RFC 8785 structures example (integers only)', () => {
    const input = JSON.parse('{"1":{"f":{"f":"hi","F":5},"\\n":56.0},"10":{},"":"empty","a":{},"111":[{"e":"yes","E":"no"}],"A":{}}');
    expect(canonicalize(input)).toBe('{"":"empty","1":{"\\n":56,"f":{"F":5,"f":"hi"}},"10":{},"111":[{"E":"no","e":"yes"}],"A":{},"a":{}}');
  });

  it('rejects floats and unsafe integers (money is centavos, ratios are strings)', () => {
    expect(() => canonicalize({ amount: 12.5 })).toThrow(NonCanonicalNumberError);
    expect(() => canonicalize([2 ** 53])).toThrow(NonCanonicalNumberError);
    expect(() => canonicalize({ n: Number.NaN })).toThrow(NonCanonicalNumberError);
    expect(() => canonicalize({ n: 1n })).toThrow(NonCanonicalNumberError);
    expect(canonicalize({ ratio: '0.0474', n: -0, big: Number.MAX_SAFE_INTEGER })).toBe('{"big":9007199254740991,"n":0,"ratio":"0.0474"}');
  });

  it('serializes dates (RFC 3339 UTC ms), bytes (base64url), omits undefined properties, rejects the rest', () => {
    expect(canonicalize({ at: new Date('2026-10-12T14:32:05.123Z'), b: Buffer.from([0xfb, 0xff]), u: undefined, t: true, z: null }))
      .toBe('{"at":"2026-10-12T14:32:05.123Z","b":"-_8","t":true,"z":null}');
    expect(() => canonicalize([undefined])).toThrow(TypeError);
    expect(() => canonicalize({ m: new Map() })).toThrow(TypeError);
    expect(() => canonicalize({ f: () => 1 })).toThrow(TypeError);
    expect(() => canonicalize({ s: '\ud800' })).toThrow(TypeError);
    expect(jcs({ b: 1, a: 'á' }).toString('utf8')).toBe('{"a":"á","b":1}');
  });
});
