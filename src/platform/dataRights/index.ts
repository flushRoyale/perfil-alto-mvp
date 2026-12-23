// The dataRights registry (§10.7 download, §10.13.3 deletion executor, §20.1 DataRightsContributor): every module that
// holds borrower data contributes one export section and one erase step. Sections are unique; erase steps are 3-6
// (the executor runs them in step order, then by MODULE_KEYS order inside a step).
import type { DataRightsContributor, ModuleManifest } from '../../contracts/module.ts';
import type { ModuleKey } from '../../contracts/vocab.ts';
import { MODULE_KEYS } from '../../contracts/vocab.ts';

export interface DataRightsEntry { module: ModuleKey; contributor: DataRightsContributor }

/** Boot problems of the declared contributors. */
export function dataRightsProblems(manifests: readonly Pick<ModuleManifest, 'key' | 'dataRights'>[]): string[] {
  const p: string[] = [];
  const seen = new Map<string, string>();
  for (const m of manifests) {
    const c = m.dataRights;
    if (!c) continue;
    if (!/^[a-z][a-z0-9_]{1,40}$/.test(c.section)) p.push(`dataRights of ${m.key}: bad section name ${c.section}`);
    const prev = seen.get(c.section);
    if (prev) p.push(`dataRights section ${c.section} declared by ${prev} and ${m.key}`);
    seen.set(c.section, m.key);
    if (![3, 4, 5, 6].includes(c.eraseStep)) p.push(`dataRights of ${m.key}: eraseStep must be 3-6`);
  }
  return p;
}

/** platform.dataRights: the contributors in execution order (erase step, then registry order). */
export function createDataRights(manifests: readonly Pick<ModuleManifest, 'key' | 'dataRights'>[]): { contributors(): readonly DataRightsEntry[] } {
  const list: DataRightsEntry[] = manifests.filter((m) => m.dataRights).map((m) => ({ module: m.key, contributor: m.dataRights as DataRightsContributor }));
  list.sort((a, b) => a.contributor.eraseStep - b.contributor.eraseStep || MODULE_KEYS.indexOf(a.module) - MODULE_KEYS.indexOf(b.module));
  return { contributors: () => list };
}
