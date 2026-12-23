// The environment a contract suite runs in (§20.10): the service under test (fake or real), transactions of a given role
// acting as a persona, request contexts, and the ids of the rows the persona seed created (`refs`). Phase A runs every
// suite against its fake (`fakeContractEnv`, test/foundation/fakes.test.ts); each owner runs the same suite against its
// real implementation (`t.contractEnv(key)` of createTestPlatform, src/modules/<owner>/test/contract.test.ts).
import type { BorrowerCtx, OrgUserCtx } from '../../../src/contracts/http.ts';
import type { BorrowerPersonaKey, OrgPersonaKey } from '../../../src/contracts/personas.ts';
import type { DbRole, Tx } from '../../../src/contracts/platform.ts';
import type { CertificateId, ConsentId, DocumentId, UploadId, Uuid } from '../../../src/contracts/primitives.ts';

/** Who a transaction acts as: app_borrower → borrower; app_lender → lenderUser (+ the consent of consentOf); app_staff → staff. */
export interface ContractActor { borrower?: BorrowerPersonaKey; lenderUser?: OrgPersonaKey; staff?: OrgPersonaKey; consentOf?: BorrowerPersonaKey }

export interface ContractRefs {
  /** The active certificate of a persona (Juana). */
  certificateId(p: BorrowerPersonaKey): CertificateId;
  /** The active loan_evaluation consent of a persona (Juana → Banco A, PA-2026-000123). */
  consentId(p: BorrowerPersonaKey): ConsentId;
  /** The rebuild referral of a persona (Mario). */
  referralId(p: BorrowerPersonaKey): Uuid;
  /** The parsed statements of a persona (Rosa: 8). */
  documentIds(p: BorrowerPersonaKey): readonly DocumentId[];
}

export interface ContractEnv<S> {
  service: S;
  /** Fakes throw FakeRoleError on a wrong role; real implementations fail with a DB error or KeyUnavailableError. */
  isFake: boolean;
  clock: { now(): Date };
  refs: ContractRefs;
  tx<T>(role: DbRole, fn: (tx: Tx) => Promise<T>, as?: ContractActor): Promise<T>;
  borrowerCtx(p: BorrowerPersonaKey): Promise<BorrowerCtx>;
  orgUser(p: OrgPersonaKey): OrgUserCtx;
  /** A completed, unconsumed upload of the persona (documents.consumeUpload); optional. */
  newUpload?(p: BorrowerPersonaKey): Promise<UploadId>;
}

export type MakeContractEnv<S> = () => Promise<ContractEnv<S>>;
