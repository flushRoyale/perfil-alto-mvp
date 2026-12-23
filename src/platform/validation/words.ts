// Word splitting for the forbidden-word checks (§4.1, §20.6): remove accents (NFD), split camelCase,
// then split on non-letters. Shared by the schema inventory test, the migration lint and the static checks.
import { FORBIDDEN_ATTRIBUTE_WORD, FORBIDDEN_OUTWARD_WORD } from '../../contracts/vocab.ts';

/** 'templateId_ubicación' → ['template', 'Id', 'ubicacion']. */
export function splitWords(text: string): string[] {
  const plain = text.normalize('NFD').replace(/[̀-ͯ]/g, '');
  const camel = plain.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
  return camel.split(/[^A-Za-z]+/).filter((w) => w.length > 0);
}

/** Words of `text` that match FORBIDDEN_ATTRIBUTE_WORD (NN-7: ethnicity, language, religion, politics, gender, location…). */
export function forbiddenAttributeWords(text: string): string[] {
  return splitWords(text).filter((w) => FORBIDDEN_ATTRIBUTE_WORD.test(w));
}

/** Words of `text` that match FORBIDDEN_OUTWARD_WORD (no score, rating, grade, rank… in outward fields). */
export function forbiddenOutwardWords(text: string): string[] {
  return splitWords(text).filter((w) => FORBIDDEN_OUTWARD_WORD.test(w));
}
