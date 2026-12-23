// ReferenceDataService + loader (§3.6 step 4, §20.2) and LegalTextService (AS8): idempotent loading of the synthetic
// content, synchronous lookups, business days with the holiday file, legal versions with change detection.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { IsoDate, LenderId, YearMonth } from '../../src/contracts/primitives.ts';
import { PERSONAS } from '../../src/contracts/personas.ts';
import { createLegalTextService, LegalContentError } from '../../src/platform/legal/index.ts';
import { createReferenceDataService, loadReferenceContent } from '../../src/platform/reference/index.ts';
import { REPO_ROOT, insertGrantee, openTestPlane, type TestPlane } from '../harness/index.ts';

let t: TestPlane;
beforeAll(async () => { t = await openTestPlane(); await insertGrantee(t); });
afterAll(() => t.close());

describe('reference data', () => {
  it('loads benchmarks and shock periods once (append-only tables, missing versions only)', async () => {
    const first = await loadReferenceContent(t.db, { rootDir: REPO_ROOT, plane: 'BO-B', ids: t.ids, clock: t.clock });
    expect(first.benchmarks).toBeGreaterThan(10);
    expect(first.shocks).toBe(1);
    expect(await loadReferenceContent(t.db, { rootDir: REPO_ROOT, plane: 'BO-B', ids: t.ids, clock: t.clock })).toEqual({ benchmarks: 0, shocks: 0 });
  });

  it('serves grantees, branches, benchmarks, shocks and business days synchronously', async () => {
    const ref = createReferenceDataService({ db: t.db, rootDir: REPO_ROOT, clock: t.clock });
    await ref.load();
    const g = ref.grantee(PERSONAS.orgs.bancoa.id as LenderId);
    expect(g).toMatchObject({ code: 'BANCOA', displayName: 'Banco A' });
    expect(g.defaultRequest.required).toContain('identity:verified');
    expect(ref.granteeByCode('BANCOA').lenderId).toBe(PERSONAS.orgs.bancoa.id);
    expect(ref.branch(PERSONAS.orgs.bancoa.branches['16JUL'].id as never).name).toBe('Agencia 16 de Julio');
    expect(() => ref.granteeByCode('NOPE')).toThrow();
    expect(ref.currentBenchmarkVersion()).toBe('bo-b-2026-10');
    expect(ref.benchmarks().find((b) => b.category === 'food' && b.hhMin === 3)?.p10Centavos).toBe(100000);
    expect(ref.shockFor('2026-05' as YearMonth)?.code).toBe('blockade-2026-05');
    expect(ref.shockFor('2026-06' as YearMonth)?.code).toBe('blockade-2026-05');
    expect(ref.shockFor('2026-07' as YearMonth)).toBeNull();
    expect(ref.isBusinessDay('2026-10-12' as IsoDate)).toBe(true);               // Monday
    expect(ref.isBusinessDay('2026-10-17' as IsoDate)).toBe(false);              // Saturday
    expect(ref.isBusinessDay('2026-01-01' as IsoDate)).toBe(false);              // holiday
    const fri = new Date('2026-10-16T14:00:00.000Z');                            // Friday 10:00 La Paz
    expect(ref.addBusinessDays(fri, 1).toISOString()).toBe('2026-10-19T14:00:00.000Z');
    expect(ref.addBusinessDays(fri, 5).toISOString()).toBe('2026-10-23T14:00:00.000Z');
    expect(ref.addBusinessDays(new Date('2026-12-31T14:00:00.000Z'), 1).toISOString()).toBe('2027-01-04T14:00:00.000Z');   // Jan 1 holiday + weekend
  });
});

describe('legal texts', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'legal-'));
  const write = (folder: string, version: string, body: string, approved = 'null') => {
    fs.mkdirSync(path.join(tmp, 'content', 'legal', folder), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'content', 'legal', folder, `${version}.es.md`),
      `---\nversion: ${version}\neffective_from: 2026-10-01\ntitle: Términos de uso\nchange_summary: Primera versión\napproved_ref: ${approved}\nsummary: {"puntos":["a"]}\n---\n${body}\n`);
  };
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('loads versions, serves the current one, refuses edited versions and reports unapproved texts for pilot', async () => {
    write('terms', '1.0.0', 'BORRADOR — confirmar con abogado.\n\nTexto sintético.');
    write('terms', '1.1.0', 'BORRADOR — confirmar con abogado.\n\nTexto sintético 2.', 'ASFI-2026-01');
    const legal = createLegalTextService({ db: t.db, rootDir: tmp, clock: t.clock, ids: t.ids });
    expect(await legal.load()).toEqual({ inserted: 2 });
    expect(await legal.load()).toEqual({ inserted: 0 });
    expect(legal.current('terms').version).toBe('1.1.0');
    expect(legal.current('terms').summary).toEqual({ puntos: ['a'] });
    expect(legal.history('terms').map((v) => v.version)).toEqual(['1.1.0', '1.0.0']);
    expect(legal.get('terms', '1.0.0')?.approvedRef).toBeNull();
    expect(() => legal.current('privacy')).toThrow();
    const problems = legal.problemsForPilot();
    expect(problems.some((p) => p.includes('privacy'))).toBe(true);
    expect(problems.some((p) => p.startsWith('legal text terms'))).toBe(false);
    write('terms', '1.0.0', 'Texto cambiado sin nueva versión.');
    await expect(legal.load()).rejects.toThrow(LegalContentError);
  });
});
