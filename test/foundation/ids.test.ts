import { describe, expect, it } from 'vitest';
import {
  CROCKFORD_ALPHABET, certificatePublicId, createIdService, createUuidV7Generator, encodeCrockford, formatCode4x4,
  isCrockford, isUuid, normalizeCrockford, randomCrockford, requestIdFromUuid, shareCode, shortCode, uuidV7Timestamp,
} from '../../src/platform/ids/index.ts';
import { FakeClock } from '../../src/platform/clock/index.ts';

describe('UUIDv7', () => {
  it('has version 7, RFC 9562 variant, embeds the clock ms, and is lowercase', () => {
    const gen = createUuidV7Generator(() => Date.parse('2026-10-12T14:00:00.000Z'));
    const u = gen();
    expect(isUuid(u)).toBe(true);
    expect(u[14]).toBe('7');
    expect(['8', '9', 'a', 'b']).toContain(u[19]);
    expect(uuidV7Timestamp(u)).toBe(Date.parse('2026-10-12T14:00:00.000Z'));
    expect(u).toBe(u.toLowerCase());
  });

  it('is strictly ordered within a process, even for many ids in the same millisecond and when the clock goes back', () => {
    let now = Date.parse('2026-10-12T14:00:00.000Z');
    const gen = createUuidV7Generator(() => now);
    const ids: string[] = [];
    for (let i = 0; i < 10_000; i++) {
      if (i === 5000) now -= 60_000;                                 // clock jumps backwards
      if (i === 7000) now += 120_000;
      ids.push(gen());
    }
    const sorted = [...ids].sort();
    expect(sorted).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('IdService.uuid follows the fake clock', () => {
    const clock = new FakeClock('2027-01-01T00:00:00.000Z');
    const ids = createIdService({ clock });
    expect(uuidV7Timestamp(ids.uuid())).toBe(Date.parse('2027-01-01T00:00:00.000Z'));
    clock.advance('1h');
    expect(uuidV7Timestamp(ids.uuid())).toBe(Date.parse('2027-01-01T01:00:00.000Z'));
  });
});

describe('Crockford base32 and codes', () => {
  it('uses the Crockford alphabet and normalizes input (case, O→0, I/L→1, hyphens)', () => {
    expect(CROCKFORD_ALPHABET).toHaveLength(32);
    expect(CROCKFORD_ALPHABET).not.toMatch(/[ILOU]/);
    expect(normalizeCrockford('k7m2-9qxd')).toBe('K7M29QXD');
    expect(normalizeCrockford('o1l i')).toBe('0111');
    expect(isCrockford('K7M29QXD', 8)).toBe(true);
    expect(isCrockford('K7M29QXU', 8)).toBe(false);
    expect(encodeCrockford(Buffer.from([0xff]))).toBe('7Z');
    expect(encodeCrockford(Buffer.alloc(16))).toBe('0'.repeat(26));
    expect(formatCode4x4('k7m29qxd')).toBe('K7M2-9QXD');
    for (let i = 0; i < 200; i++) expect(isCrockford(randomCrockford(12), 12)).toBe(true);
  });

  it('short codes are 8 Crockford characters and never contain 3 consecutive digits', () => {
    for (let i = 0; i < 3000; i++) {
      const c = shortCode();
      expect(isCrockford(c, 8)).toBe(true);
      expect(c).not.toMatch(/\d{3}/);
    }
  });

  it('share codes, certificate ids and request ids have the §4.1 shapes', () => {
    expect(shareCode()).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(certificatePublicId()).toMatch(/^CRT-[0-9A-HJKMNP-TV-Z]{10}$/);
    const gen = createUuidV7Generator(() => Date.parse('2026-10-12T14:00:00.000Z'));
    const rid = requestIdFromUuid(gen());
    expect(rid).toMatch(/^req_0[0-9A-HJKMNP-TV-Z]{25}$/);
  });
});

describe('IdService references and applicant ids', () => {
  it('trackingNo / applicationRef format the yearly sequence of next_yearly_ref (schema object of stage A2)', async () => {
    const { openTestDb, adminExec } = await import('../harness/db.ts');
    const db = await openTestDb();
    await adminExec(db, `
      CREATE TABLE yearly_counters (kind text, year int, last bigint NOT NULL, PRIMARY KEY (kind, year));
      CREATE FUNCTION next_yearly_ref(p_kind text, p_year int) RETURNS bigint LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
        INSERT INTO yearly_counters VALUES (p_kind, p_year, 1) ON CONFLICT (kind, year) DO UPDATE SET last = yearly_counters.last + 1 RETURNING last $$;
      GRANT EXECUTE ON FUNCTION next_yearly_ref(text, int) TO app_system;`);
    const clock = new FakeClock('2026-12-31T23:30:00.000Z');                  // 19:30 La Paz: still 2026
    const ids = createIdService({ clock });
    const sys = { request_id: 'r', job: 'test' };
    expect(await db.withRole('app_system', sys, (tx) => ids.trackingNo(tx))).toBe('RC-2026-000001');
    expect(await db.withRole('app_system', sys, (tx) => ids.trackingNo(tx))).toBe('RC-2026-000002');
    expect(await db.withRole('app_system', sys, (tx) => ids.applicationRef(tx))).toBe('PA-2026-000001');
    clock.advance('5h');                                                         // 2027 in La Paz
    expect(await db.withRole('app_system', sys, (tx) => ids.trackingNo(tx))).toBe('RC-2027-000001');
    await db.close();
  });

  it('applicantId is deterministic per (lender, borrower), unlinkable across lenders, apl_ + 26 Crockford', async () => {
    const { LocalKms } = await import('../../src/platform/kms/index.ts');
    const kms = LocalKms.fromSeed({ plane: 'BO-B', seed: 'ids' });
    const ids = createIdService({ kms });
    const b = '0192f0aa-0000-7000-8000-000000000001' as never;
    const a1 = ids.applicantId('0192e001-0000-7000-8000-000000000001' as never, b);
    expect(a1).toMatch(/^apl_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(ids.applicantId('0192e001-0000-7000-8000-000000000001' as never, b)).toBe(a1);
    expect(ids.applicantId('0192e001-0000-7000-8000-000000000002' as never, b)).not.toBe(a1);
    expect(() => createIdService().applicantId('x' as never, b)).toThrow(/needs a KMS/);
    kms.destroy();
  });
});
