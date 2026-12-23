// tools/static-checks.ts (§2.4, §10.11, §19.5, §21.2): the repository is clean, and every rule fires on a bad sample.
import { describe, expect, it } from 'vitest';
import { RULES, checkCopy, checkSource, runStaticChecks, type RuleName } from '../../tools/static-checks.ts';
import { REPO_ROOT } from '../harness/index.ts';

const rules = (rel: string, src: string): RuleName[] => checkSource(rel, src).map((v) => v.rule as RuleName);
const S = (...parts: string[]): string => parts.join('');            // keeps the bad samples out of this file's own scan

describe('static checks', () => {
  it('the repository has no violations', () => {
    const v = runStaticChecks(REPO_ROOT);
    expect(v.map((x) => `${x.file}:${x.line} ${x.rule}`)).toEqual([]);
  });

  it('fires every source rule on a bad sample', () => {
    const cases: [RuleName, string, string][] = [
      ['pglite', 'src/platform/x.ts', S('const d = new PG', 'lite();')],
      ['math_random', 'src/platform/x.ts', S('const n = Math.', 'random();')],
      ['unsafe_admin', 'src/modules/consent/x.ts', S('await db.unsafe', 'Admin();')],
      ['module_import', 'src/modules/consent/x.ts', S("import { y } from '../profile/", "index.ts';")],
      ['fakes_import', 'src/modules/consent/x.ts', S("import { createFakeServices } from '../../contracts/", "fakes/index.ts';")],
      ['inline_script', 'src/modules/consent/views/x.tsx', S('const v = <scr', 'ipt>alert(1)</script>;')],
      ['inline_style', 'src/modules/consent/views/x.tsx', S('const v = <p sty', 'le="color:red">x</p>;')],
      ['raw_html', 'src/modules/consent/views/x.tsx', S('const v = <div dangerously', 'SetInnerHTML={{ __html: x }} />;')],
      ['planes_literal', 'src/modules/consent/x.ts', S("ctx.platform.planes.", "get('BO-B');")],
      ['untagged_sql', 'src/modules/consent/x.ts', S('await tx.query(`SEL', 'ECT 1 FROM borrowers`);')],
      ['eval', 'src/modules/consent/x.ts', S('ev', 'al("1+1");')],
      ['geolocation', 'static/js/x.js', S('navigator.geo', 'location.getCurrentPosition(f);')],
      ['third_party_script', 'static/js/x.js', S("fetch('https://", "tracker.example/x');")],
      ['cipher', 'src/platform/x.ts', S("createCipheriv('aes-128-", "cbc', k, iv);")],
      ['forge_verify', 'src/platform/x.ts', S("import forge from 'node-forge';\nforge.pki.certificateFromPem(p).ver", 'ify(c);')],
      ['test_only', 'test/foundation/x.test.ts', S('it.on', "ly('x', () => {});")],
      ['outward_word', 'src/modules/lender/api/x.ts', S('return { risk_sco', 're: 1 };')],
      ['system_label', 'src/modules/consent/routes/web.tsx', S("await ctx.platform.sys", "tem('consent.anything', async (tx) => 1);")],
      ['system_label', 'src/modules/outputs/routes/web.tsx', S("await ctx.platform.sys", "tem(label, async (tx) => 1);")],
      ['system_tx', 'src/modules/consent/routes/web.tsx', S("await ctx.platform.planes.webPlane().db.with", "Role('app_system', c, fn);")],
    ];
    for (const [rule, rel, src] of cases) expect(rules(rel, src), `${rule}: ${RULES[rule]}`).toContain(rule);
  });

  it('allows the legitimate cases: tests may use .tsx scripts, harness may use unsafeAdmin, Sprite is the raw() exception', () => {
    expect(rules('test/harness/x.ts', S('await db.unsafe', 'Admin();'))).toEqual([]);
    expect(rules('src/platform/db/x.ts', S('await db.unsafe', 'Admin();'))).toEqual([]);
    expect(rules('test/foundation/x.test.tsx', S('const v = <scr', 'ipt>x</script>;'))).toEqual([]);
    expect(rules('src/platform/x.ts', S('const t = sql`SEL', 'ECT 1`;'))).toEqual([]);
    expect(rules('src/platform/x.ts', S("const iv = randomBytes(12); createCipheriv('aes-256-gcm', k, iv);"))).toEqual([]);
    expect(rules('src/modules/consent/x.ts', S("const n = Math.random(); // static-checks: allow math_random demo"))).toEqual([]);
    expect(rules('src/modules/outputs/routes/web.tsx', S("await ctx.platform.sys", "tem('outputs.ceiling_ensure_current', async (tx) => 1);"))).toEqual([]);
    expect(rules('src/modules/consent/seed.ts', S('await ctx.sys', 'tem(async (tx) => 1);'))).toEqual([]);
    expect(rules('src/modules/consent/jobs.ts', S("await ctx.plane.db.with", "Role('app_system', c, fn);"))).toEqual([]);
  });

  it('copy lint (§10.11): sentence length, jargon, exclamations in copy.es.ts', () => {
    const long = `export const X = { a: '${Array.from({ length: 22 }, (_, i) => `palabra${i}`).join(' ')}.' };`;
    expect(checkCopy('src/modules/consent/copy.es.ts', long).map((v) => v.rule)).toContain('copy_length');
    expect(checkCopy('src/modules/consent/copy.es.ts', "export const X = { a: 'Tu consentimiento se guardó.' };").map((v) => v.rule)).toContain('copy_jargon');
    expect(checkCopy('src/modules/consent/copy.es.ts', "export const X = { a: '¡Listo! ¡Ya está!' };").map((v) => v.rule)).toContain('copy_exclaim');
    expect(checkCopy('src/modules/consent/copy.es.ts', "export const X = { a: 'Tu permiso se guardó. Puedes cancelar cuando quieras.' };")).toEqual([]);
  });
});
