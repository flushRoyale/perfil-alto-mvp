// tools/secrets-scan.ts (§5.11): no key material in the repository; each rule fires on a synthetic sample.
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { looksLikeKeyLiteral, runSecretsScan, scanContent } from '../../tools/secrets-scan.ts';
import { REPO_ROOT } from '../harness/index.ts';

const rulesOf = (rel: string, s: string | Buffer) => scanContent(rel, Buffer.isBuffer(s) ? s : Buffer.from(s)).map((f) => f.rule);

describe('secrets scan', () => {
  it('the repository (minus var/, node_modules/, .tools/) holds no key material', () => {
    expect(runSecretsScan(REPO_ROOT).map((f) => `${f.file}:${f.line} ${f.rule}`)).toEqual([]);
  });

  it('finds PEM blocks and private keys generated at runtime', () => {
    const { privateKey } = generateKeyPairSync('ed25519');
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    expect(rulesOf('src/x.ts', `const k = \`${pem}\`;`)).toContain('pem_block');
  });

  it('finds 32/64-byte base64 or hex literals assigned to key-like names', () => {
    const hex = randomBytes(32).toString('hex');
    const b64 = randomBytes(32).toString('base64');
    expect(rulesOf('src/x.ts', `const apiKey = '${hex}';`)).toContain('assigned_secret');
    expect(rulesOf('tools/x.ts', `export default { pepper: "${b64}" };`)).toContain('assigned_secret');
    expect(rulesOf('src/x.ts', `const sessionToken = '${randomBytes(64).toString('hex')}';`)).toContain('assigned_secret');
    expect(rulesOf('src/x.ts', `const documentId = '${hex}';`)).toEqual([]);                       // not a key-like name
    expect(rulesOf('src/x.ts', `const apiKey = '${hex}'; // secrets-scan: allow test vector`)).toEqual([]);
    expect(looksLikeKeyLiteral('a'.repeat(64))).toBe(true);
    expect(looksLikeKeyLiteral('not-a-key-at-all-but-long-enough-to-check-0123')).toBe(false);
  });

  it('finds PKCS#12 files by extension or structure', () => {
    expect(rulesOf('var-like/pdf-signer.p12', Buffer.from([0x30, 0x82, 0x01]))).toEqual(['pkcs12']);
    const der = Buffer.concat([Buffer.from([0x30, 0x82, 0x05, 0x00]), Buffer.from([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x0c, 0x0a, 0x01]), randomBytes(16)]);
    expect(rulesOf('docs/x.bin', der)).toEqual(['pkcs12']);
  });
});
