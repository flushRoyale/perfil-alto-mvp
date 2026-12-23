// `npm run static-checks` (§2.4, §10.11, §19.5, §21.2, §24.1 item 16): source rules the type checker cannot see.
// Runs inside `npm test` through test/foundation/static-checks.test.ts. Exit 0 = clean, 1 = violations (listed as
// file:line rule message). A line can be exempted only with `// static-checks: allow <rule> <reason>` on the line
// itself or the line above (reviewed like any code).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FORBIDDEN_OUTWARD_WORD, SYSTEM_TX_ALLOWLIST, type ModuleKey } from '../src/contracts/vocab.ts';

export interface Violation { file: string; line: number; rule: string; message: string }

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['node_modules', 'var', '.tools', '.git', 'docs', 'content', 'db']);
const CODE_EXT = /\.(ts|tsx|js|mjs)$/;

export const RULES = {
  pglite: 'new PGlite( only in src/platform/db/pglite.ts',
  math_random: 'Math.random is forbidden (use node:crypto randomBytes/randomInt)',
  unsafe_admin: 'db.unsafeAdmin( only in src/platform/db/**, tools/** and test/harness/** (§4.2)',
  module_import: 'a module may not import another module\'s code (use src/contracts/** and ROUTES)',
  fakes_import: 'src/contracts/fakes/ may be imported only by tests',
  inline_script: 'no inline <script> in JSX (CSP): load JS by src with the nonce',
  inline_style: 'no style= attributes in JSX (CSP): use classes from static/app.css',
  raw_html: 'no raw()/dangerouslySetInnerHTML (§19.5)',
  planes_literal: 'planes.get( with a string literal: plane ids come from config / ctx.plane',
  untagged_sql: 'SQL in a template literal without the sql tag',
  eval: 'eval / new Function are forbidden',
  geolocation: 'navigator.geolocation is forbidden (NN-7)',
  third_party_script: 'no third-party script or URL in pages or static JS (CSP default-src \'self\')',
  cipher: 'only AES-256-GCM with 12-byte random IVs (NN-2): no other cipher, no ECB',
  forge_verify: 'no node-forge signature/certificate verification outside test/ (audit exception GHSA-86w9-cpqp-85rv)',
  test_only: '.only( in a test would skip the rest of the suite',
  outward_word: 'score/rating/grade/probability/rank/percentile in an outward key (§14.1 "not a score")',
  system_label: 'platform.system(label, …) needs a string-literal label from SYSTEM_TX_ALLOWLIST[<own module>] (§20.0)',
  system_tx: 'a request handler opens app_system only through platform.system(label, fn) (§20.0)',
  copy_length: 'copy.es.ts: sentences ≤ 20 words and ≤ 12 on average (§10.11)',
  copy_jargon: 'copy.es.ts: jargon in borrower copy (§10.11 plain words)',
  copy_exclaim: 'copy.es.ts: more than one exclamation per string (§10.11)',
} as const;
export type RuleName = keyof typeof RULES;

const allowed = (lines: readonly string[], i: number, rule: RuleName): boolean => {
  const re = new RegExp(`static-checks: allow ${rule}\\b`);
  return re.test(lines[i] ?? '') || re.test(lines[i - 1] ?? '');
};

/** Blanks line and block comments (keeps line breaks, so line numbers stay right). */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:\\'"`])\/\/[^\n]*/g, (m, p: string) => p + ' '.repeat(m.length - p.length));
}

const isTest = (rel: string): boolean => rel.startsWith('test/') || /\/test\//.test(rel) || /\.test\.tsx?$/.test(rel);

/** Checks one source file (repo-relative path, contents). */
export function checkSource(rel: string, src: string): Violation[] {
  const out: Violation[] = [];
  if (rel === 'tools/static-checks.ts') return out;            // its own rule patterns
  const lines = src.split('\n');
  const code = stripComments(src).split('\n');
  const hit = (i: number, rule: RuleName, message: string = RULES[rule]): void => {
    if (!allowed(lines, i, rule)) out.push({ file: rel, line: i + 1, rule, message });
  };
  const inSrc = rel.startsWith('src/');
  const inTools = rel.startsWith('tools/');
  const inStatic = rel.startsWith('static/');
  const tsx = rel.endsWith('.tsx') && inSrc && !isTest(rel);   // pages: JSX rules apply to non-test src/
  const importsForge = /from 'node-forge'|require\('node-forge'\)/.test(src);
  const moduleOf = /^src\/modules\/([a-z]+)\//.exec(rel)?.[1] ?? null;
  const usesCipher = /createCipheriv\s*\(/.test(src);
  code.forEach((l, i) => {
    if (/new PGlite\s*\(/.test(l) && rel !== 'src/platform/db/pglite.ts') hit(i, 'pglite');
    if (/Math\.random\s*\(/.test(l) && (inSrc || inTools || inStatic)) hit(i, 'math_random');
    if (/\.unsafeAdmin\s*\(/.test(l) && !(rel.startsWith('src/platform/db/') || inTools || rel.startsWith('test/harness/'))) hit(i, 'unsafe_admin');
    for (const m of l.matchAll(/(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g)) {
      const spec = m[1] as string;
      if (spec.startsWith('.')) {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
        const tm = /^src\/modules\/([a-z]+)\//.exec(target);
        if (moduleOf && tm && tm[1] !== moduleOf) hit(i, 'module_import', `${RULES.module_import} (${moduleOf} → ${tm[1]})`);
        if (/^src\/contracts\/fakes(\/|$)/.test(target) && !isTest(rel) && !rel.startsWith('src/contracts/fakes/')) hit(i, 'fakes_import');
      }
    }
    if (tsx && /<script(?![^>]*\bsrc=)[^>]*>/.test(l)) hit(i, 'inline_script');
    if (tsx && /\sstyle=\{?["'`{]/.test(l)) hit(i, 'inline_style');
    if ((inSrc || inTools) && /dangerouslySetInnerHTML|\braw\s*\(/.test(l) && !rel.endsWith('/ui/Sprite.tsx')) hit(i, 'raw_html');
    if (/planes\.get\s*\(\s*['"`]/.test(l)) hit(i, 'planes_literal');
    if (inSrc && !rel.startsWith('src/platform/db/') && /(^|[^\w.])`\s*(SELECT|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|WITH\s+\w+\s+AS)\b/i.test(l) && !/sql\s*`/.test(l)) hit(i, 'untagged_sql');
    if ((inSrc || inTools || inStatic) && /(^|[^\w.])(eval\s*\(|new\s+Function\s*\()/.test(l)) hit(i, 'eval');
    if (/navigator\.geolocation/.test(l)) hit(i, 'geolocation');
    if (tsx && /<script[^>]*\bsrc=["'{]?`?(https?:)?\/\//.test(l)) hit(i, 'third_party_script');
    if (inStatic && /['"`]https?:\/\/(?!localhost)/.test(l)) hit(i, 'third_party_script');
    if ((inSrc || inTools) && (/-ecb['"]/i.test(l) || /createCipheriv\s*\(\s*['"](?!aes-256-gcm['"])/.test(l) || /createDecipheriv\s*\(\s*['"](?!aes-256-gcm['"])/.test(l))) hit(i, 'cipher');
    if (importsForge && !isTest(rel) && /\.verify\s*\(|verifyCertificateChain|pkcs7\.messageFrom|createCaStore/.test(l)) hit(i, 'forge_verify');
    if (isTest(rel) && /\b(describe|it|test)\.only\s*\(/.test(l)) hit(i, 'test_only');
  });
  if ((inSrc || inTools) && usesCipher && !/randomBytes\(\s*12\s*\)/.test(src)) {
    const i = lines.findIndex((l) => /createCipheriv\s*\(/.test(l));
    hit(i, 'cipher', `${RULES.cipher} (no randomBytes(12) IV in this file)`);
  }
  if (moduleOf && !isTest(rel) && /\/(providers|api|routes|views)\b|providers\.ts$/.test(rel)) {
    code.forEach((l, i) => {
      for (const m of l.matchAll(/["']?([A-Za-z_][A-Za-z0-9_]*)["']?\s*:/g)) {
        const words = (m[1] as string).replace(/([a-z])([A-Z])/g, '$1 $2').split(/[^A-Za-z]+/).filter(Boolean);
        if (words.some((w) => FORBIDDEN_OUTWARD_WORD.test(w))) hit(i, 'outward_word', `${RULES.outward_word}: ${m[1]}`);
      }
    });
  }
  if (moduleOf && !isTest(rel)) {
    const allowedLabels = new Set<string>(SYSTEM_TX_ALLOWLIST[moduleOf as ModuleKey] ?? []);
    const seedFile = /\/seed(\.ts|\/)/.test(rel);                // SeedContext.system(fn) takes no label
    const handlerFile = /^src\/modules\/[a-z]+\/(routes|views)\//.test(rel);
    code.forEach((l, i) => {
      if (!seedFile) {
        for (const m of l.matchAll(/\.system\s*\(\s*(?:(['"`])([^'"`]*)\1)?/g)) {
          const label = m[2];
          if (label === undefined) hit(i, 'system_label', `${RULES.system_label} (not a string literal)`);
          else if (!allowedLabels.has(label)) hit(i, 'system_label', `${RULES.system_label}: ${label}`);
        }
      }
      if (handlerFile && /withRole\s*\(\s*['"`]app_system['"`]/.test(l)) hit(i, 'system_tx');
    });
  }
  if (/^src\/modules\/[a-z]+\/copy\.es\.ts$/.test(rel)) out.push(...checkCopy(rel, src));
  return out;
}

/** Jargon that never appears in borrower copy (§10.11; legal texts live in content/legal, not in copy.es.ts). */
export const JARGON: readonly RegExp[] = [/\bconsentimientos?\b/i, /\btecho de asequibilidad\b/i, /\bmediana\b/i, /\bobligaciones\b/i, /\bOTP\b/, /\bscopes?\b/i,
  /\btokens?\b/i, /\bKYC\b/, /\bhash(es)?\b/i];

/** Copy lint over the string literals of a copy.es.ts file. */
export function checkCopy(rel: string, src: string): Violation[] {
  const out: Violation[] = [];
  const lines = src.split('\n');
  lines.forEach((l, i) => {
    for (const m of l.matchAll(/(['"`])((?:\\.|(?!\1).){3,})\1/g)) {
      const s = (m[2] as string).replace(/\{[a-z_]+\}/gi, 'x');
      if (!/[A-Za-zÁÉÍÓÚÑáéíóúñ]{3,}/.test(s) || !/\s/.test(s)) continue;
      const sentences = s.split(/[.!?¿¡:;]+/).map((x) => x.trim()).filter(Boolean);
      const counts = sentences.map((x) => x.split(/\s+/).filter(Boolean).length);
      const max = Math.max(0, ...counts);
      const avg = counts.length ? counts.reduce((a, b) => a + b, 0) / counts.length : 0;
      if ((max > 20 || avg > 12) && !allowed(lines, i, 'copy_length')) out.push({ file: rel, line: i + 1, rule: 'copy_length', message: `${RULES.copy_length}: max ${max}, avg ${avg.toFixed(1)}` });
      for (const j of JARGON) if (j.test(s) && !allowed(lines, i, 'copy_jargon')) out.push({ file: rel, line: i + 1, rule: 'copy_jargon', message: `${RULES.copy_jargon}: ${j.source}` });
      if ((s.match(/!/g) ?? []).length > 1 && !allowed(lines, i, 'copy_exclaim')) out.push({ file: rel, line: i + 1, rule: 'copy_exclaim', message: RULES.copy_exclaim });
    }
  });
  return out;
}

/** Every checked file of the repository (src, tools, test, static JS), repo-relative with forward slashes. */
export function sourceFiles(root = ROOT): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') && e.name !== '.') continue;
      const full = path.join(dir, e.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(full); continue; }
      if (e.isFile() && CODE_EXT.test(e.name) && /^(src|tools|test|static)\//.test(rel)) out.push(rel);
    }
  };
  walk(root);
  return out.sort();
}

export function runStaticChecks(root = ROOT): Violation[] {
  return sourceFiles(root).flatMap((rel) => checkSource(rel, fs.readFileSync(path.join(root, rel), 'utf8')));
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry === fileURLToPath(import.meta.url)) {
  const v = runStaticChecks();
  for (const x of v) process.stdout.write(`${x.file}:${x.line} ${x.rule} ${x.message}\n`);
  process.stdout.write(v.length ? `static-checks: ${v.length} violation(s)\n` : `static-checks: OK (${sourceFiles().length} files)\n`);
  process.exit(v.length ? 1 : 0);
}
