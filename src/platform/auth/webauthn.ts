// WebAuthn helpers over @simplewebauthn/server (§6.1 borrower passkeys, §6.2 org users): user verification is
// always required, attestation 'none', algorithms ES256 / EdDSA / RS256, the expected origin is the listener origin
// and the RP ID its host. Challenges are 32 random bytes stored server-side (single use, short TTL).
import { randomBytes } from 'node:crypto';
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from '@simplewebauthn/server';

export const WEBAUTHN_ALGS = [-7, -8, -257] as const;                // ES256, EdDSA, RS256
export const CHALLENGE_TTL_MS = 5 * 60_000;

export const rpIdOf = (origin: string): string => new URL(origin).hostname;
export const newChallenge = (): Buffer => randomBytes(32);

export interface RegistrationOptionsInput {
  rpName: string; origin: string; userId: Uint8Array; userName: string; userDisplayName: string; challenge: Buffer;
  residentKey: 'required' | 'preferred'; attachment?: 'platform' | 'cross-platform'; excludeCredentialIds?: readonly Buffer[];
}

export async function registrationOptions(i: RegistrationOptionsInput): Promise<unknown> {
  return generateRegistrationOptions({
    rpName: i.rpName, rpID: rpIdOf(i.origin), userID: new Uint8Array(i.userId), userName: i.userName, userDisplayName: i.userDisplayName,
    challenge: new Uint8Array(i.challenge), attestationType: 'none', timeout: CHALLENGE_TTL_MS,
    authenticatorSelection: { residentKey: i.residentKey, userVerification: 'required', ...(i.attachment ? { authenticatorAttachment: i.attachment } : {}) },
    excludeCredentials: (i.excludeCredentialIds ?? []).map((id) => ({ id: id.toString('base64url') })),
    supportedAlgorithmIDs: [...WEBAUTHN_ALGS],
  });
}

export interface VerifiedCredential { credentialId: Buffer; publicKey: Buffer; counter: number; aaguid: string; backedUp: boolean; deviceType: string; transports: string[] }

/** Verifies an attestation; null when invalid (bad origin/RP/challenge, no UV, unsupported algorithm). */
export async function verifyRegistration(i: { response: unknown; challenge: Buffer; origin: string }): Promise<VerifiedCredential | null> {
  try {
    const r = await verifyRegistrationResponse({
      response: i.response as RegistrationResponseJSON, expectedChallenge: i.challenge.toString('base64url'), expectedOrigin: i.origin,
      expectedRPID: rpIdOf(i.origin), requireUserVerification: true, supportedAlgorithmIDs: [...WEBAUTHN_ALGS],
    });
    if (!r.verified || !r.registrationInfo.userVerified) return null;
    const cred = r.registrationInfo.credential;
    return {
      credentialId: Buffer.from(cred.id, 'base64url'), publicKey: Buffer.from(cred.publicKey), counter: cred.counter, aaguid: r.registrationInfo.aaguid,
      backedUp: r.registrationInfo.credentialBackedUp, deviceType: r.registrationInfo.credentialDeviceType, transports: [...(cred.transports ?? [])],
    };
  } catch {
    return null;
  }
}

export async function authenticationOptions(i: { origin: string; challenge: Buffer; allowCredentialIds?: readonly Buffer[] }): Promise<unknown> {
  return generateAuthenticationOptions({
    rpID: rpIdOf(i.origin), challenge: new Uint8Array(i.challenge), timeout: CHALLENGE_TTL_MS, userVerification: 'required',
    ...(i.allowCredentialIds ? { allowCredentials: i.allowCredentialIds.map((id) => ({ id: id.toString('base64url') })) } : {}),
  });
}

/** The credential id an assertion claims (to look the credential up before verifying), or null. */
export function assertionCredentialId(response: unknown): Buffer | null {
  const r = response as { id?: unknown; rawId?: unknown } | null;
  if (!r || typeof r.id !== 'string' || !/^[A-Za-z0-9_-]{16,1400}$/.test(r.id)) return null;
  return Buffer.from(r.id, 'base64url');
}

/** Verifies an assertion against a stored credential; null when invalid (incl. no UV or a non-increasing counter). */
export async function verifyAssertion(i: { response: unknown; challenge: Buffer; origin: string; credential: { id: Buffer; publicKey: Buffer; counter: number } }): Promise<{ newCounter: number } | null> {
  try {
    const r = await verifyAuthenticationResponse({
      response: i.response as AuthenticationResponseJSON, expectedChallenge: i.challenge.toString('base64url'), expectedOrigin: i.origin,
      expectedRPID: rpIdOf(i.origin), requireUserVerification: true,
      credential: { id: i.credential.id.toString('base64url'), publicKey: new Uint8Array(i.credential.publicKey), counter: i.credential.counter },
    });
    if (!r.verified || !r.authenticationInfo.userVerified) return null;
    return { newCounter: r.authenticationInfo.newCounter };
  } catch {
    return null;
  }
}

/** The challenge an attestation/assertion's clientDataJSON carries (to find the stored challenge row). */
export function clientChallenge(response: unknown): Buffer | null {
  try {
    const r = response as { response?: { clientDataJSON?: unknown } };
    if (typeof r?.response?.clientDataJSON !== 'string') return null;
    const cd = JSON.parse(Buffer.from(r.response.clientDataJSON, 'base64url').toString('utf8')) as { challenge?: unknown };
    return typeof cd.challenge === 'string' ? Buffer.from(cd.challenge, 'base64url') : null;
  } catch {
    return null;
  }
}
