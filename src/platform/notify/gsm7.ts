// GSM-7 rendering for SMS (§17.4): transliterate to the GSM 03.38 alphabet (á í ó ú → a i o u, «» → ", emoji
// removed; ñ, é, ü and ¿ are GSM characters and stay) and count septets (extension characters count twice).
const BASIC = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const EXTENSION = '^{}\\[~]|€\f';
const BASIC_SET = new Set([...BASIC]);
const EXT_SET = new Set([...EXTENSION]);

const MAP: Readonly<Record<string, string>> = {
  'á': 'a', 'í': 'i', 'ó': 'o', 'ú': 'u', 'Á': 'A', 'Í': 'I', 'Ó': 'O', 'Ú': 'U', 'â': 'a', 'ê': 'e', 'ô': 'o', 'ç': 'c',
  '«': '"', '»': '"', '“': '"', '”': '"', '„': '"', '‘': "'", '’': "'", '‚': "'", '–': '-', '—': '-', '…': '...', ' ': ' ',
  '•': '-', '·': '-', '\t': ' ',
};

/** Transliterates to GSM-7; characters with no GSM form (emoji, symbols) are removed. */
export function toGsm7(s: string): string {
  let out = '';
  for (const ch of s.normalize('NFC')) {
    if (BASIC_SET.has(ch) || EXT_SET.has(ch)) { out += ch; continue; }
    const m = MAP[ch];
    if (m !== undefined) { out += m; continue; }
    const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
    if (base.length === 1 && BASIC_SET.has(base)) { out += base; continue; }
    // emoji, variation selectors, other scripts: dropped
  }
  return out.replace(/ {2,}/g, ' ');
}

export function isGsm7(s: string): boolean {
  for (const ch of s) if (!BASIC_SET.has(ch) && !EXT_SET.has(ch)) return false;
  return true;
}

/** Length in septets (one SMS = 160). */
export function gsm7Length(s: string): number {
  let n = 0;
  for (const ch of s) n += EXT_SET.has(ch) ? 2 : 1;
  return n;
}

export const SMS_MAX_SEPTETS = 160;
