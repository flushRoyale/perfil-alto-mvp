// src/contracts/primitives.ts
declare const brand: unique symbol;
export type Brand<T, B extends string> = T & { readonly [brand]: B };
export type Uuid = Brand<string, 'Uuid'>;                       // UUIDv7, lowercase
export type BorrowerId = Uuid; export type OrgUserId = Uuid; export type OrgId = Uuid; export type LenderId = Uuid;   // lender = control orgs.id = grantees.lender_id
export type ConsentId = Uuid; export type DocumentId = Uuid; export type IdentityCheckId = Uuid; export type CertificateId = Uuid;
export type ApplicationId = Uuid; export type ReviewItemId = Uuid; export type UploadId = Uuid;
export type CertificatePublicId = Brand<string, 'CertificatePublicId'>;   // 'CRT-' + 10 Crockford
export type ApplicantId = Brand<string, 'ApplicantId'>;                   // 'apl_' + 26 chars
export type RequestId = Brand<string, 'RequestId'>;                       // 'req_' + 26 chars
export type IsoDateTime = Brand<string, 'IsoDateTime'>;                   // RFC 3339 UTC with ms (§5.8)
export type IsoDate = Brand<string, 'IsoDate'>;                           // YYYY-MM-DD, La Paz calendar
export type YearMonth = Brand<string, 'YearMonth'>;                       // YYYY-MM
export interface Money { readonly centavos: number }                      // integer, never float (§2.4)
export type PlaneId = 'BO-B' | 'BO-A' | 'PY-B';                           // only BO-B enabled; BO-A test-only (§3.3)
