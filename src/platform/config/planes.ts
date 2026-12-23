// Data planes (§3.3, NN-3): validation of the plane table and the runtime PlaneRegistry.
import path from 'node:path';
import { PlaneDisabledError } from '../../contracts/errors.ts';
import type { ControlPlaneHandle, PlaneHandle, PlaneRegistry } from '../../contracts/platform.ts';
import type { PlaneId } from '../../contracts/primitives.ts';
import type { ControlPlaneConfig, DataPlaneConfig } from './schema.ts';

export const KNOWN_PLANES: readonly PlaneId[] = ['BO-B', 'BO-A', 'PY-B'];

/** Problems in the plane table (empty = valid). Tests may enable BO-A (nn03) by passing their own table. */
export function planeConfigProblems(planes: readonly DataPlaneConfig[], control: ControlPlaneConfig, webPlane: PlaneId): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const p of planes) {
    if (!KNOWN_PLANES.includes(p.id)) problems.push(`unknown plane ${p.id}`);
    if (ids.has(p.id)) problems.push(`plane ${p.id} declared twice`);
    ids.add(p.id);
    if (p.enabled) {
      for (const k of ['dbDir', 'objectsDir', 'vaultDir'] as const) if (!p[k]) problems.push(`enabled plane ${p.id} needs ${k}`);
    } else {
      for (const k of ['dbDir', 'objectsDir', 'vaultDir'] as const) if (p[k]) problems.push(`disabled plane ${p.id} must not have ${k} (no directories, no keys)`);
    }
  }
  const enabled = planes.filter((p) => p.enabled);
  if (!enabled.some((p) => p.id === webPlane)) problems.push(`WEB_PLANE ${webPlane} is not an enabled plane`);
  // No two enabled planes (or a plane and the control plane) may share a directory.
  const owners = new Map<string, string>();
  const claim = (dir: string | undefined, who: string): void => {
    if (!dir) return;
    const d = path.resolve(dir);
    const prev = owners.get(d);
    if (prev) problems.push(`${who} shares directory ${d} with ${prev}`);
    else owners.set(d, who);
  };
  for (const p of enabled) {
    claim(p.dbDir, `${p.id}.dbDir`);
    claim(p.objectsDir, `${p.id}.objectsDir`);
    claim(p.vaultDir, `${p.id}.vaultDir`);
  }
  claim(control.dbDir, 'control.dbDir');
  claim(control.objectsDir, 'control.objectsDir');
  claim(control.vaultDir, 'control.vaultDir');
  // A directory nested in another plane's directory is shared too.
  const all = [...owners.entries()];
  for (const [a, wa] of all) for (const [b, wb] of all) {
    if (a !== b && b.startsWith(a + path.sep)) problems.push(`${wb} (${b}) lies inside ${wa} (${a})`);
  }
  return problems;
}

/** Boot check (§3.3): two planes may never share a KEK (nor any other key). `fingerprints` = LocalKms.fingerprints(). */
export function sharedKeyProblems(fingerprintsByPlane: Readonly<Record<string, Readonly<Record<string, string>>>>): string[] {
  const seen = new Map<string, string>();
  const problems: string[] = [];
  for (const [plane, fps] of Object.entries(fingerprintsByPlane)) {
    for (const [key, fp] of Object.entries(fps)) {
      const prev = seen.get(fp);
      if (prev && !prev.startsWith(`${plane}:`)) problems.push(`${plane}:${key} has the same key material as ${prev}`);
      else if (!prev) seen.set(fp, `${plane}:${key}`);
    }
  }
  return problems;
}

/** Runtime registry of the enabled data planes. Plane ids come from config, never from user input (§3.3). */
export function createPlaneRegistry(handles: readonly PlaneHandle[], webPlane: PlaneId, _control?: ControlPlaneHandle): PlaneRegistry {
  const byId = new Map(handles.map((h) => [h.id, h]));
  if (!byId.has(webPlane)) throw new PlaneDisabledError(webPlane);
  return {
    get(id: PlaneId): PlaneHandle {
      const h = byId.get(id);
      if (!h) throw new PlaneDisabledError(id);
      return h;
    },
    enabled: () => [...byId.keys()],
    webPlane: () => byId.get(webPlane) as PlaneHandle,
  };
}
