// Content-Security-Policy values (§19.2). One fresh 128-bit nonce per response; JS only through <script src nonce>.
import { randomBytes } from 'node:crypto';

/** 128-bit nonce, base64 (§19.1 secureHeaders). */
export function newNonce(): string {
  return randomBytes(16).toString('base64');
}

/** The exact policy for HTML pages (web, partner, console); `upgrade-insecure-requests` only on HTTPS. */
export function htmlCsp(nonce: string, o: { https: boolean }): string {
  const p = [
    "default-src 'none'", `script-src 'self' 'nonce-${nonce}'`, "style-src 'self'", "img-src 'self' blob:", "media-src 'self' blob:",
    "connect-src 'self'", "font-src 'none'", "object-src 'none'", "frame-src 'none'", "worker-src 'self'", "manifest-src 'self'",
    "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'", "require-trusted-types-for 'script'", "trusted-types 'none'",
  ];
  if (o.https) p.push('upgrade-insecure-requests');
  return p.join('; ');
}

/** Display copies and PDFs served inline (§11.4). */
export const SANDBOX_CSP = "sandbox; default-src 'none'";

export const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), browsing-topics=()';
export const PERMISSIONS_POLICY_CAMERA = 'camera=(self), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), browsing-topics=()';

/** HSTS (§5.10): two years + preload in staging/pilot; 5 minutes without includeSubDomains/preload for `dev:https`. */
export const HSTS_STRICT = 'max-age=63072000; includeSubDomains; preload';
export const HSTS_DEV = 'max-age=300';
