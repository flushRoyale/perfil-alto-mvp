// tools/audit-check.ts (orchestrator decision on npm audit, 2026-10-13): high/critical advisories fail unless excepted
// in docs/security/audit-exceptions.json with an unexpired date. Offline: a recorded `npm audit --json` shape.
import { describe, expect, it } from 'vitest';
import { advisoriesOf, evaluateAudit, readExceptions } from '../../tools/audit-check.ts';

const REPORT = {
  auditReportVersion: 2,
  vulnerabilities: {
    'node-forge': { name: 'node-forge', severity: 'high', via: [{ source: 1, name: 'node-forge', title: 'forge signature issue', url: 'https://github.com/advisories/GHSA-86w9-cpqp-85rv', severity: 'high', range: '<=1.4.0' }] },
    '@signpdf/signer-p12': { name: '@signpdf/signer-p12', severity: 'high', via: ['node-forge'] },
    'source-map-js': { name: 'source-map-js', severity: 'high', via: [{ source: 2, name: 'source-map-js', title: 'sm', url: 'https://github.com/advisories/GHSA-68fv-2mgg-jv7q', severity: 'high' }] },
    lodashy: { name: 'lodashy', severity: 'moderate', via: [{ source: 3, name: 'lodashy', title: 'x', url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc', severity: 'moderate' }] },
  },
};

describe('audit-check', () => {
  const exceptions = readExceptions();
  it('the exceptions file has the two approved exceptions with every field', () => {
    expect(exceptions.map((e) => [e.id, e.package, e.expires])).toEqual([
      ['GHSA-86w9-cpqp-85rv', 'node-forge', '2026-11-13'], ['GHSA-68fv-2mgg-jv7q', 'source-map-js', '2026-10-15']]);
    for (const e of exceptions) expect(e.approved_by).toBe('orchestrator; pending security-owner sign-off');
  });

  it('passes while both exceptions are valid; moderate advisories never block', () => {
    const v = evaluateAudit(advisoriesOf(REPORT), exceptions, '2026-10-13');
    expect(v.ok).toBe(true);
    expect(v.excepted.map((a) => a.id).sort()).toEqual(['GHSA-68fv-2mgg-jv7q', 'GHSA-86w9-cpqp-85rv']);
    expect(v.lower).toBe(1);
  });

  it('fails once an exception expires (source-map-js on 2026-10-15) and on any unlisted high/critical advisory', () => {
    const expired = evaluateAudit(advisoriesOf(REPORT), exceptions, '2026-10-15');
    expect(expired.ok).toBe(false);
    expect(expired.blocking).toEqual([expect.objectContaining({ id: 'GHSA-68fv-2mgg-jv7q', why: 'expired' })]);
    const extra = { vulnerabilities: { ...REPORT.vulnerabilities, newpkg: { via: [{ source: 9, name: 'newpkg', title: 't', url: 'https://github.com/advisories/GHSA-zzzz-yyyy-xxxx', severity: 'critical' }] } } };
    expect(evaluateAudit(advisoriesOf(extra), exceptions, '2026-10-13').blocking).toEqual([expect.objectContaining({ id: 'GHSA-zzzz-yyyy-xxxx', why: 'not_excepted' })]);
  });

  it('refuses an unreadable report', () => {
    expect(() => advisoriesOf({})).toThrow(/vulnerabilities/);
  });
});
