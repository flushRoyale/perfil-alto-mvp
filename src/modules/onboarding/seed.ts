// Onboarding seed (§22.2): the borrower personas of src/contracts/personas.ts with the rows signup writes (borrower,
// DEK, PIN credentials, a first trusted device), then their KYC state: verified identity for the KYC-passed personas,
// an open identity review for Luis and Carmen, Elena and Tomás still capturing. The first device's secret is thrown
// away: a browser logs in as a persona through the new-device flow (code + PIN), so its device cools off 24 h.
// Idempotent: a persona that already exists is left as it is. Synthetic data only (is_synthetic = true).
import { randomBytes } from 'node:crypto';
import type { SeedContext } from '../../contracts/module.ts';
import { DEV_PIN, PERSONAS, type BorrowerPersonaKey } from '../../contracts/personas.ts';
import type { BorrowerId, Uuid } from '../../contracts/primitives.ts';
import type { BusinessType, KycStatus, OnboardingStep } from '../../contracts/vocab.ts';
import { hashPin, type PlatformFieldCrypto } from '../../platform/crypto/index.ts';
import { sql } from '../../platform/db/sql.ts';

const DAY = 86_400_000;
const DOB: Readonly<Record<BorrowerPersonaKey, string>> = {
  juana: '1984-03-12', rosa: '1990-07-25', mario: '1979-11-02', pedro: '1987-01-30', luis: '1993-05-17', carmen: '1988-09-09', elena: '1995-12-01', tomas: '1991-04-21',
};

interface PersonaState { status: 'active' | 'onboarding'; step: OnboardingStep; kyc: KycStatus }
export function personaState(k: BorrowerPersonaKey): PersonaState {
  if (k === 'elena') return { status: 'onboarding', step: 'ci_front', kyc: 'not_started' };
  if (k === 'tomas') return { status: 'onboarding', step: 'ci_back', kyc: 'not_started' };
  if (k === 'luis' || k === 'carmen') return { status: 'active', step: 'done', kyc: 'review' };
  return { status: 'active', step: 'done', kyc: 'verified' };
}

const pinProfile = (): 'test' | 'default' => (process.env['PIN_ARGON2_PROFILE'] === 'test' || process.env['NODE_ENV'] === 'test' ? 'test' : 'default');

export async function seedOnboarding(ctx: SeedContext): Promise<void> {
  const crypto = ctx.platform.crypto as PlatformFieldCrypto;
  if (typeof crypto.prepareBorrowerKey !== 'function') throw new Error('onboarding seed: the platform crypto cannot create borrower keys');
  const plane = ctx.plane;
  const now = ctx.clock.now();
  const verifiedAt = new Date(now.getTime() - 30 * DAY);

  for (const k of Object.keys(PERSONAS.borrowers) as BorrowerPersonaKey[]) {
    const p = PERSONAS.borrowers[k];
    const borrowerId = p.id as BorrowerId;
    const exists = await ctx.system((tx) => tx.maybeOne(sql`SELECT 1 AS x FROM borrowers WHERE id = ${borrowerId}`));
    if (exists) continue;
    const st = personaState(k);

    // 1. the rows signup writes (outside any transaction: the DEK and the PIN hash)
    const key = await crypto.prepareBorrowerKey(plane.id, borrowerId);
    const pin = await hashPin(DEV_PIN, { borrowerId, pepper: plane.kms.pinPepper(), profile: pinProfile() });
    const deviceId = ctx.platform.ids.uuid() as Uuid;
    const deviceHash = crypto.bidx('device', randomBytes(32).toString('base64url'));
    const bound = new Date(now.getTime() - 40 * DAY);
    await plane.db.withRole('app_auth', { request_id: 'req_seed_onboarding' }, async (tx) => {
      const phoneEnc = await crypto.sealWithPreparedKey(tx, key, { table: 'borrowers', column: 'phone_enc', rowId: borrowerId, owner: { borrowerId } }, p.phone);
      await tx.execute(sql`INSERT INTO borrowers (id, status, is_synthetic, phone_enc, phone_bidx, onboarding_step, acquisition_channel, created_at, updated_at)
        VALUES (${borrowerId}, 'onboarding', true, ${phoneEnc}, ${crypto.bidx('phone', p.phone)}, 'ci_front', 'direct', ${bound}, ${bound})`);
      await crypto.storeBorrowerKey(tx, key);
      await tx.execute(sql`INSERT INTO borrower_credentials (borrower_id, pin_hash, pin_pepper_version, pin_set_at) VALUES (${borrowerId}, ${pin.hash}, ${pin.pepperVersion}, ${bound})`);
      await tx.execute(sql`INSERT INTO borrower_devices (id, borrower_id, device_hash, status, first_device, bound_at, consent_capable_at, ua_family, last_seen_at)
        VALUES (${deviceId}, ${borrowerId}, ${deviceHash}, 'trusted', true, ${bound}, ${bound}, 'chrome-android', ${bound})`);
    });

    // 2. the KYC state (app_system: the identity rows are written by the identity pipeline in production)
    const checkId = ctx.platform.ids.uuid() as Uuid;
    await ctx.system(async (tx) => {
      const decided = st.kyc === 'verified';
      await tx.execute(sql`INSERT INTO identity_checks (id, borrower_id, attempt_no, purpose, vendor, vendor_ref, liveness_mode, risk_level, doc_result,
          liveness_result, face_result, auto_outcome, final_decision, decided_by, status, created_at, decided_at, media_delete_after, media_deleted_at)
        VALUES (${checkId}, ${borrowerId}, 1, 'onboarding', 'mock', ${`mock-${k}`}, 'passive', 'low', 'authentic', 'pass', 'match',
          ${st.kyc === 'review' ? 'review' : decided ? 'verified' : null}, ${decided ? 'verified' : null}, ${decided ? 'auto' : null},
          ${decided ? 'decided' : st.kyc === 'review' ? 'submitted' : 'created'}, ${verifiedAt}, ${decided ? verifiedAt : null},
          ${new Date(verifiedAt.getTime() + 90 * DAY)}, ${decided ? verifiedAt : null})`);
      if (decided) {
        const ref = (column: string) => ({ table: 'borrower_identity', column, rowId: borrowerId, owner: { borrowerId } });
        await tx.execute(sql`INSERT INTO borrower_identity (borrower_id, full_name_enc, ci_enc, ci_bidx, dob_enc, is_adult, identity_check_id, verified_at)
          VALUES (${borrowerId}, ${await crypto.seal(tx, ref('full_name_enc'), p.fullName)},
            ${await crypto.seal(tx, ref('ci_enc'), { number: p.ci, complement: null, expedition: p.exp })}, ${crypto.bidx('ci', p.ci)},
            ${await crypto.seal(tx, ref('dob_enc'), DOB[k])}, true, ${checkId}, ${verifiedAt})`);
      }
      await tx.execute(sql`UPDATE borrowers SET status = ${st.status}, onboarding_step = ${st.step}, kyc_status = ${st.kyc},
        kyc_verified_at = ${decided ? verifiedAt : null}, updated_at = ${now} WHERE id = ${borrowerId}`);
    });
    if (st.kyc === 'review') {
      await ctx.platform.reviews.open({ queue: k === 'carmen' ? 'duplicate' : 'identity', subjectType: 'identity_check', subjectId: checkId, borrowerId,
        priority: 3, reasonCodes: [k === 'carmen' ? 'DUPLICATE_CI' : 'LOW_FACE_SCORE'] });
    }

    // 3. basic info (business type, self-reported), as the borrower
    if (st.step === 'done') {
      await ctx.asBorrower(k, (tx) => tx.execute(sql`INSERT INTO borrower_business (borrower_id, business_type, gremio_id, years_operating, updated_at)
        VALUES (${borrowerId}, ${p.business as BusinessType}, ${PERSONAS.orgs.gremio.id}, ${k === 'juana' ? 8 : 4}, ${verifiedAt})`));
    }
  }
}
