// Module registry (§2.3 item 1): imports the 8 manifests in MODULE_KEYS order. Never edited in Phase B.
import type { ModuleManifest } from '../contracts/module.ts';
import { MODULE_KEYS, type ModuleKey } from '../contracts/vocab.ts';
import { manifest as onboarding } from './onboarding/index.ts';
import { manifest as documents } from './documents/index.ts';
import { manifest as profile } from './profile/index.ts';
import { manifest as consent } from './consent/index.ts';
import { manifest as outputs } from './outputs/index.ts';
import { manifest as lender } from './lender/index.ts';
import { manifest as consoleModule } from './console/index.ts';
import { manifest as selfservice } from './selfservice/index.ts';

const BY_KEY: { readonly [K in ModuleKey]: ModuleManifest } = {
  onboarding, documents, profile, consent, outputs, lender, console: consoleModule, selfservice,
};

/** All manifests, in registry + seed order (MODULE_KEYS). */
export const MODULE_MANIFESTS: readonly ModuleManifest[] = MODULE_KEYS.map((k) => BY_KEY[k]);

export function getManifest(key: ModuleKey): ModuleManifest {
  return BY_KEY[key];
}
