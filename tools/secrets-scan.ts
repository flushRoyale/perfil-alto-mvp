// `npm run secrets-scan` (§5.11): scans the repository except var/, node_modules/ and .tools/ for key material that
// must live only in the vault: PEM blocks, private-key headers, 32/64-byte base64 or hex literals assigned to names
// matching /key|secret|pepper|token|pass/i, and PKCS#12 files. Runs inside `npm test` (secrets-scan.test.ts).
// Exit 0 = clean, 1 = findings. A test vector can be exempted with `// secrets-scan: allow <reason>` on its line or
// the line above (reviewed like any code).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Finding { file: string; line: number; rule: 'pem_block' | 'private_key' | 'assigned_secret' | 'pkcs12'; excerpt: string }

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['node_modules', 'var', '.tools', '.git']);
const MAX_BYTES = 4 * 1024 * 1024;

const DASH5 = '-'.repeat(5);
const PEM = new RegExp(`${DASH5}BEGIN [A-Z0-9 ]{3,40}${DASH5}`);
const PRIV = new RegExp(`PRIVATE KEY${DASH5}`);
const NAME = /(key|secret|pepper|token|pass(word|phrase)?)/i;
// identifier (or quoted key) assigned / mapped to a long base64(url) or hex string literal
const ASSIGN = /([A-Za-z_$][\w$]*|["'][\w.-]+["'])\s*(?:[:=]|=>)\s*(?:Buffer\.from\(\s*)?(["'`])([A-Za-z0-9+/_=-]{40,})\2/g;
/** PKCS#12 / PFX: DER SEQUENCE with the pkcs-7 data OID followed by a PKCS#12 bag type OID (1.2.840.113549.1.12.10.1). */
const P12_OID = Buffer.from([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x0c, 0x0a, 0x01]);

/** A 32- or 64-byte value in base64, base64url or hex. */
export function looksLikeKeyLiteral(s: string): boolean {
  if (/^[0-9a-fA-F]+$/.test(s)) return s.length === 64 || s.length === 128;
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(s)) return false;
  const bytes = Math.floor((s.replace(/=+$/, '').length * 3) / 4);
  return (bytes === 32 || bytes === 64) && /[0-9]/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s);
}

const allowed = (lines: readonly string[], i: number): boolean => /secrets-scan: allow\b/.test(lines[i] ?? '') || /secrets-scan: allow\b/.test(lines[i - 1] ?? '');

/** Scans one file's bytes (repo-relative path). */
export function scanContent(rel: string, bytes: Buffer): Finding[] {
  const out: Finding[] = [];
  if (/\.(p12|pfx)$/i.test(rel) || (bytes[0] === 0x30 && bytes.includes(P12_OID))) {
    out.push({ file: rel, line: 1, rule: 'pkcs12', excerpt: '[binary PKCS#12]' });
    return out;
  }
  if (bytes.includes(0)) return out;                              // other binary files (PNG icons …)
  const lines = bytes.toString('utf8').split('\n');
  lines.forEach((l, i) => {
    if (allowed(lines, i)) return;
    if (PEM.test(l)) out.push({ file: rel, line: i + 1, rule: 'pem_block', excerpt: l.trim().slice(0, 60) });
    else if (PRIV.test(l)) out.push({ file: rel, line: i + 1, rule: 'private_key', excerpt: l.trim().slice(0, 60) });
    for (const m of l.matchAll(ASSIGN)) {
      const name = (m[1] as string).replace(/["']/g, '');
      if (NAME.test(name) && looksLikeKeyLiteral(m[3] as string)) out.push({ file: rel, line: i + 1, rule: 'assigned_secret', excerpt: `${name} = ${(m[3] as string).slice(0, 6)}…` });
    }
  });
  return out;
}

export function repoFiles(root = ROOT): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) out.push(path.relative(root, full).split(path.sep).join('/'));
    }
  };
  walk(root);
  return out.sort();
}

export function runSecretsScan(root = ROOT): Finding[] {
  const out: Finding[] = [];
  for (const rel of repoFiles(root)) {
    const full = path.join(root, rel);
    if (fs.statSync(full).size > MAX_BYTES) continue;
    out.push(...scanContent(rel, fs.readFileSync(full)));
  }
  return out;
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry === fileURLToPath(import.meta.url)) {
  const f = runSecretsScan();
  for (const x of f) process.stdout.write(`${x.file}:${x.line} ${x.rule} ${x.excerpt}\n`);
  process.stdout.write(f.length ? `secrets-scan: ${f.length} finding(s)\n` : `secrets-scan: OK (${repoFiles().length} files)\n`);
  process.exit(f.length ? 1 : 0);
}
