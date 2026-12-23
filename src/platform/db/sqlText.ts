// Small SQL text utilities for the migration runner and its lint: statement splitting that respects quotes,
// dollar quoting and comments; top-level comma splitting; string-literal decoding; inventory-tag parsing (§4.1).
import type { ScopeType } from '../../contracts/vocab.ts';

export interface SqlStatementText { text: string; /** 1-based line of the statement start */ line: number }

/** Splits a script into statements on top-level `;`. Comments are removed from the returned text. */
export function splitSqlStatements(script: string): SqlStatementText[] {
  const out: SqlStatementText[] = [];
  let cur = '';
  let line = 1;
  let startLine = 1;
  let i = 0;
  const n = script.length;
  const push = (): void => {
    const t = cur.trim();
    if (t) out.push({ text: t, line: startLine });
    cur = '';
  };
  while (i < n) {
    const c = script[i] as string;
    const next = script[i + 1];
    if (cur.trim() === '' && c !== ';' && !/\s/.test(c) && !(c === '-' && next === '-') && !(c === '/' && next === '*')) startLine = line;
    if (c === '\n') line++;
    if (c === '-' && next === '-') {                                   // line comment
      while (i < n && script[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && next === '*') {                                   // block comment (nesting allowed in PG)
      let depth = 0;
      while (i < n) {
        if (script[i] === '/' && script[i + 1] === '*') { depth++; i += 2; continue; }
        if (script[i] === '*' && script[i + 1] === '/') { depth--; i += 2; if (depth === 0) break; continue; }
        if (script[i] === '\n') line++;
        i++;
      }
      cur += ' ';
      continue;
    }
    if (c === "'" || c === '"') {                                      // quoted literal / identifier ('' / "" escapes)
      const q = c;
      const isE = q === "'" && /[eE]$/.test(cur) && !/[A-Za-z0-9_][eE]$/.test(cur);
      let j = i + 1;
      while (j < n) {
        if (isE && script[j] === '\\') { j += 2; continue; }
        if (script[j] === q) { if (script[j + 1] === q) { j += 2; continue; } break; }
        if (script[j] === '\n') line++;
        j++;
      }
      cur += script.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (c === '$') {                                                   // dollar quoting $tag$ … $tag$
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(script.slice(i));
      if (m && !/[A-Za-z0-9_]$/.test(cur)) {
        const tag = m[0];
        const end = script.indexOf(tag, i + tag.length);
        const stop = end < 0 ? n : end + tag.length;
        const body = script.slice(i, stop);
        line += (body.match(/\n/g) ?? []).length;
        cur += body;
        i = stop;
        continue;
      }
    }
    if (c === ';') { push(); i++; continue; }
    cur += c;
    i++;
  }
  push();
  return out;
}

/** Splits on commas at parenthesis depth 0, outside quotes. */
export function splitTopLevel(s: string, sep = ','): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i] as string;
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < s.length && !(s[j] === c && s[j + 1] !== c)) j += s[j] === c ? 2 : 1;
      cur += s.slice(i, j + 1);
      i = j;
      continue;
    }
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (c === sep && depth === 0) { parts.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

/** Index of the parenthesis closing the one at `open`, or -1. */
export function matchParen(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < s.length && !(s[j] === c && s[j + 1] !== c)) j += s[j] === c ? 2 : 1;
      i = j;
      continue;
    }
    if (c === '(') depth++;
    if (c === ')') { depth--; if (depth === 0) return i; }
  }
  return -1;
}

/** Decodes a standard SQL string literal ('it''s' → it's). Returns null when `lit` is not one. */
export function decodeSqlString(lit: string): string | null {
  const t = lit.trim();
  if (!/^'(?:[^']|'')*'$/.test(t)) return null;
  return t.slice(1, -1).replace(/''/g, "'");
}

// ── data-inventory tags (§4.1) ───────────────────────────────────────────────────────────────────
export const INVENTORY_CLASSES = ['pii', 'financial', 'biometric', 'auth', 'ops', 'ref'] as const;
export const INVENTORY_ENC = ['b', 's', 'none'] as const;
const LENDER_SCOPES: readonly (ScopeType | 'none')[] = ['identity', 'income', 'obligations', 'essentials', 'business', 'ceiling', 'certificate', 'none'];

export interface InventoryTags {
  purpose: string; retention: string; class: (typeof INVENTORY_CLASSES)[number]; enc: (typeof INVENTORY_ENC)[number];
  lender_scope: ScopeType | 'none';
}

/** Parses 'purpose=…;retention=…;class=…;enc=…;lender_scope=…'. Returns the problems found. */
export function parseInventoryTags(comment: string): { tags: InventoryTags | null; problems: string[] } {
  const problems: string[] = [];
  const map = new Map<string, string>();
  for (const part of comment.split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) { if (part.trim()) problems.push(`bad tag "${part.trim()}"`); continue; }
    const k = part.slice(0, i).trim();
    if (map.has(k)) problems.push(`duplicate tag ${k}`);
    map.set(k, part.slice(i + 1).trim());
  }
  for (const k of ['purpose', 'retention', 'class', 'enc', 'lender_scope']) if (!map.get(k)) problems.push(`missing ${k}`);
  for (const k of map.keys()) if (!['purpose', 'retention', 'class', 'enc', 'lender_scope'].includes(k)) problems.push(`unknown tag ${k}`);
  const cls = map.get('class');
  const enc = map.get('enc');
  const scope = map.get('lender_scope');
  if (cls && !(INVENTORY_CLASSES as readonly string[]).includes(cls)) problems.push(`class=${cls} not in ${INVENTORY_CLASSES.join('|')}`);
  if (enc && !(INVENTORY_ENC as readonly string[]).includes(enc)) problems.push(`enc=${enc} not in b|s|none`);
  if (scope && !(LENDER_SCOPES as readonly string[]).includes(scope)) problems.push(`lender_scope=${scope} unknown`);
  if (problems.length) return { tags: null, problems };
  return {
    tags: {
      purpose: map.get('purpose') as string, retention: map.get('retention') as string,
      class: cls as InventoryTags['class'], enc: enc as InventoryTags['enc'], lender_scope: scope as InventoryTags['lender_scope'],
    },
    problems,
  };
}
