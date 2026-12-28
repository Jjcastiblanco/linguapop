// Ayudas para leer lo que la IA dice de un texto en inglés (Nova y el resumen de un clip): citas, pistas y datos
// personales. Sin Deno ni Supabase: las pruebas corren con Vitest.

export const filled = (x: unknown): x is string => typeof x === 'string' && x.trim().length > 0;

/** Palabras en minúscula, sin puntuación ni mayúsculas (que no cuentan como error). */
export const words = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .match(/[\p{L}\p{N}]+(?:'[\p{L}]+)*/gu) ?? [];
/** Sin apóstrofos: «dont» por «don't» es puntuación, no un error. */
export const bare = (text: string): string => words(text).join(' ').replaceAll("'", '');
export const phrase = (text: string): string => ` ${words(text).join(' ')} `;

/** Lo que cambia entre la ortografía británica y la americana, solo en raíces conocidas: «four» no es «for». */
const BRITISH: ReadonlyArray<readonly [RegExp, string]> = [
  [/(?<=^(?:neighb|col|fav|flav|hon|hum|lab|rum|behavi|harb|parl|endeav))our/, 'or'],
  [/(?<=^(?:organ|real|recogn|apolog|memor|emphas|summar|critic|special))is(?=e|ing|ation)/, 'iz'],
  [/(?<=^(?:anal|paral))ys(?=e|ing)/, 'yz'],
  [/^(cent|theat|lit|met|kilomet|centimet)re(?=s?$)/, '$1er'],
  [/(?<=^(?:trave|cance|mode|labe|fue))ll(?=ed|er|ing)/, 'l'],
  [/(?<=^(?:def|off|lic))ence(?=s?$)/, 'ense'],
  [/(?<=^(?:catal|dial))ogue(?=s?$)/, 'og'],
  [/^grey/, 'gray'],
  [/^programme(?=s?$)/, 'program'],
  [/^pyjamas$/, 'pajamas'],
  [/^mum(?=s?$)/, 'mom'],
];
const american = (text: string): string =>
  words(text)
    .map((w) => BRITISH.reduce((x, [from, to]) => x.replace(from, to), w))
    .join(' ');
/** ¿Son lo mismo, escrito a la británica y a la americana? Las dos formas están bien. */
export const sameSpelling = (a: string, b: string): boolean => american(a) === american(b);

/** Palabras inglesas que en una pista en español son otra palabra: sueltas no regalan nada. */
const ALSO_SPANISH = new Set(['a', 'he', 'me', 'no', 'has', 'come', 'son']);

/** ¿La pista regala la respuesta? Trae una palabra nueva de la forma correcta, o señala la palabra que sobra. */
export function givesAway(
  hint: string,
  correct: string,
  userText: string,
  language: 'es' | 'en' = 'en',
): boolean {
  if (phrase(hint).includes(phrase(correct))) return true;
  const said = new Set(words(userText));
  const inHint = words(hint);
  const telling = (w: string) => !said.has(w) && !(language === 'es' && ALSO_SPANISH.has(w));
  if (words(correct).some((w) => telling(w) && inHint.includes(w))) return true;
  // Si corregir es solo quitar una palabra, nombrarla entre comillas ya es la respuesta.
  const right = new Set(words(correct));
  const onlyRemoves = [...right].every((w) => said.has(w));
  const quoted = [...hint.matchAll(/["“«]([^"”»]+)["”»]|(?<!\p{L})'(.+?)'(?!\p{L})/gu)].flatMap(
    (m) => words(m[1] ?? m[2] ?? ''),
  );
  return onlyRemoves && quoted.some((w) => said.has(w) && !right.has(w));
}

/** Correos, enlaces y teléfonos: no se citan aunque la revisión diga que el mensaje es seguro. */
export const PERSONAL = /@|https?:|www\.|(?:\d[\s().-]*){6,}/i;

export const fields = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
