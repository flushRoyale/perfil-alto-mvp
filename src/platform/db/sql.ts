// The `sql` tag (§19.4): the only way to build SQL. Every interpolated value becomes a $n parameter;
// interpolated fragments are inlined (their parameters renumbered); identifiers go through sql.ident().
import type { SqlStatement } from '../../contracts/platform.ts';

const PARTS = Symbol.for('perfilalto.sql.parts');

interface Parts { readonly strings: readonly string[]; readonly values: readonly unknown[] }

/** A statement built by the tag. `Tx.query` refuses plain `{ text, values }` objects. */
export interface SqlFragment extends SqlStatement { readonly [PARTS]: Parts }

class Statement implements SqlFragment {
  readonly [PARTS]: Parts;
  #text: string | undefined;
  constructor(parts: Parts) { this[PARTS] = parts; }
  get text(): string {
    if (this.#text === undefined) {
      const { strings } = this[PARTS];
      let t = strings[0] ?? '';
      for (let i = 1; i < strings.length; i++) t += `$${i}${strings[i]}`;
      this.#text = t;
    }
    return this.#text;
  }
  get values(): readonly unknown[] { return this[PARTS].values; }
  toJSON(): { text: string; values: number } { return { text: this.text, values: this.values.length }; }   // never logs values
}

export function isSqlStatement(v: unknown): v is SqlFragment {
  return typeof v === 'object' && v !== null && PARTS in v;
}

function build(strings: readonly string[], values: readonly unknown[]): SqlFragment {
  const outStrings: string[] = [strings[0] ?? ''];
  const outValues: unknown[] = [];
  values.forEach((v, i) => {
    const next = strings[i + 1] ?? '';
    if (isSqlStatement(v)) {
      const p = v[PARTS];
      outStrings[outStrings.length - 1] += p.strings[0] ?? '';
      for (let j = 0; j < p.values.length; j++) {
        outValues.push(p.values[j]);
        outStrings.push(p.strings[j + 1] ?? '');
      }
      outStrings[outStrings.length - 1] += next;
    } else {
      if (v === undefined) throw new TypeError(`sql: undefined value at parameter ${outValues.length + 1}`);
      outValues.push(v);
      outStrings.push(next);
    }
  });
  return new Statement({ strings: outStrings, values: outValues });
}

const IDENT_PART = /^[a-z_][a-z0-9_]{0,62}$/;

export interface SqlTag {
  (strings: TemplateStringsArray, ...values: unknown[]): SqlFragment;
  /** A double-quoted identifier (lowercase snake_case, optionally schema-qualified). Never user input. */
  ident(name: string): SqlFragment;
  /** Joins fragments with a separator fragment (default `, `). */
  join(items: readonly SqlFragment[], separator?: SqlFragment): SqlFragment;
  /** The empty fragment. */
  readonly empty: SqlFragment;
}

export const sql: SqlTag = Object.assign(
  (strings: TemplateStringsArray, ...values: unknown[]): SqlFragment => build(strings, values),
  {
    ident(name: string): SqlFragment {
      const parts = name.split('.');
      if (parts.length > 2 || !parts.every((p) => IDENT_PART.test(p))) throw new TypeError(`sql.ident: invalid identifier ${JSON.stringify(name)}`);
      return build([parts.map((p) => `"${p}"`).join('.')], []);
    },
    join(items: readonly SqlFragment[], separator: SqlFragment = build([', '], [])): SqlFragment {
      const values: unknown[] = [];
      items.forEach((item, i) => {
        if (i > 0) values.push(separator);
        values.push(item);
      });
      return build(new Array<string>(values.length + 1).fill(''), values);
    },
    empty: build([''], []),
  },
);
