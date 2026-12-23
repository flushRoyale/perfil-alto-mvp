// Icons from the static/icons.svg sprite (§10.9 ≤ 8 KB). Icons always come with visible text (§10.12), so the SVG is
// aria-hidden. This file is the only place allowed to use raw()/dangerouslySetInnerHTML (§19.5); it needs neither.
import type { IconName } from '../../contracts/vocab.ts';
import { REPO_ROOT } from '../config/load.ts';
import { assetPath } from '../pwa/static.ts';

export const ICON_NAMES: readonly IconName[] = ['id-card', 'qr', 'paperclip', 'people', 'bank', 'house', 'store', 'calculator', 'file-check',
  'chart', 'sprout', 'shield', 'lock', 'phone', 'trash', 'download', 'alert', 'check', 'clock', 'speaker'];

export function Sprite(p: { name: IconName; class?: string }) {
  return (
    <svg class={p.class ? `icon ${p.class}` : 'icon'} aria-hidden="true" focusable="false" width="24" height="24">
      <use href={`${assetPath(REPO_ROOT, 'icons.svg')}#${p.name}`} />
    </svg>
  );
}
