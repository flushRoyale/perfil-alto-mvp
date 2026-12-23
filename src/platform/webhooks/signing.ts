// Webhook signing (§8.4, §8.5): RFC 9421 over ("@method" "@target-uri" "content-digest" "content-type"
// "x-perfilalto-event-id") with the plane's Ed25519 `webhook` key in the KMS; the receiver verifies with our JWKS.
import { randomBytes } from 'node:crypto';
import type { Kms } from '../../contracts/adapters.ts';
import { contentDigest, HTTPSIG_COMPONENTS, SIGNATURE_LABEL, serializeSignatureParams, signatureBase } from '../crypto/httpsig.ts';

export interface SignedWebhook { body: Buffer; headers: Record<string, string>; keyId: string }

/** Signs a webhook POST (the KMS holds the private key; the key id goes into the signature parameters first). */
export function signWebhook(kms: Kms, o: { url: string; body: Buffer; eventId: string; created: number; nonce?: string }): SignedWebhook {
  const headers: Record<string, string> = {
    'content-type': 'application/json', 'content-digest': contentDigest(o.body), 'x-perfilalto-event-id': o.eventId,
  };
  const keyId = kms.sign('webhook', Buffer.alloc(0)).keyId;                 // the current key id (no "current key" in the Kms contract)
  const params = serializeSignatureParams(HTTPSIG_COMPONENTS.webhook, { created: o.created, keyid: keyId, alg: 'ed25519', nonce: o.nonce ?? randomBytes(16).toString('base64url') });
  const base = signatureBase({ method: 'POST', targetUri: o.url, headers }, HTTPSIG_COMPONENTS.webhook, params);
  const sig = kms.sign('webhook', Buffer.from(base, 'utf8'));
  if (sig.keyId !== keyId) throw new Error('webhook key rotated while signing');
  headers['signature-input'] = `${SIGNATURE_LABEL}=${params}`;
  headers.signature = `${SIGNATURE_LABEL}=:${sig.signature.toString('base64')}:`;
  return { body: o.body, headers, keyId };
}
