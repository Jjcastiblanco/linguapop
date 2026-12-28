import type { Exercise } from '@linguapop/content';
import { levenshtein, normalizeText, similarity } from '../text';
import { ACCEPTED_SUBSTITUTIONS, judgeSpeech, substitutionOf, type SoundHint } from './sounds';
import { fixesMistake } from '../summary/summary';
import type { Answer, AnswerResult, ExerciseOf } from './answer';

/** Cuántos intentos fallidos admite emparejar y aun así cuenta como acierto. */
export const MATCH_MAX_MISTAKES = 2;
/** Una errata solo se tolera en respuestas de más de 5 letras y, dentro de ellas, en palabras de 4 o más (`TYPO_MIN_WORD_LENGTH`). */
export const TYPO_MIN_LENGTH = 6;
/** Una errata tolerada es una sola letra de diferencia. */
export const TYPO_MAX_DISTANCE = 1;
/** La palabra donde cae la errata tiene al menos 4 letras: en una más corta una letra ya es otra palabra. */
export const TYPO_MIN_WORD_LENGTH = 4;
/** Parecido mínimo (0 a 1) para dar por buena una frase dicha con voz. */
export const SPEAK_PASS_SIMILARITY = 0.72;
/** Parecido mínimo (0 a 1) cuando la frase se escribe en lugar de decirla. */
export const SPEAK_TYPED_PASS_SIMILARITY = 0.9;

/** La respuesta correcta tal como se muestra al estudiante. */
export function correctAnswerOf(exercise: Exercise): string {
  switch (exercise.type) {
    case 'mc':
      return exercise.options[exercise.answerIndex]?.text ?? '';
    case 'match':
      return exercise.pairs.map((p) => `${p.es} = ${p.en}`).join(' · ');
    default:
      return exercise.en;
  }
}

/** ¿Es correcta esta pareja (español, inglés) dentro de un ejercicio de emparejar? */
export function isCorrectPair(exercise: ExerciseOf<'match'>, es: string, en: string): boolean {
  return exercise.pairs.some((p) => p.es === es && p.en === en);
}

/**
 * ¿Es `given` una errata de `target` (ya normalizados)? Una letra de diferencia dentro de una
 * palabra de 4 letras o más, o un espacio de más o de menos. Cambiar una palabra corta por otra
 * («he» por «she», «cat» por «car») no es una errata.
 */
function isTypoOf(given: string, target: string): boolean {
  if (levenshtein(given, target) > TYPO_MAX_DISTANCE) return false;
  const g = given.split(' ');
  const t = target.split(' ');
  if (g.length !== t.length) return g.join('') === t.join('');
  const i = g.findIndex((word, k) => word !== t[k]);
  return i >= 0 && (t[i]?.length ?? 0) >= TYPO_MIN_WORD_LENGTH;
}

/** Letras dobles como una sola: «anna» y «ana» suenan igual. */
const singleLetters = (word: string) => word.replace(/(.)\1+/g, '$1');

/**
 * ¿Lo único distinto es un nombre propio escrito con otra letra doble («Anna» por «Ana»)? De oído no
 * se puede saber cómo se escribe. `target` es la frase original: el nombre se reconoce por la
 * mayúscula, que en la primera palabra no dice nada.
 */
function onlyNamesDiffer(given: string, target: string): boolean {
  const names = new Set(
    target
      .split(/\s+/)
      .slice(1)
      .filter((word) => /^\p{Lu}\p{Ll}/u.test(word))
      .map(normalizeText),
  );
  const g = normalizeText(given).split(' ');
  const t = normalizeText(target).split(' ');
  if (g.length !== t.length) return false;
  return t.every((word, i) => {
    const said = g[i] ?? '';
    return said === word || (names.has(word) && singleLetters(said) === singleLetters(word));
  });
}

/** Igual al objetivo, o con una errata si la frase es lo bastante larga. Devuelve si hubo errata. */
function compareTolerant(text: string, targets: readonly string[]): { ok: boolean; typo: boolean } {
  const given = normalizeText(text);
  const normalizedTargets = targets.map(normalizeText);
  if (normalizedTargets.includes(given)) return { ok: true, typo: false };
  const near =
    targets.some((t) => onlyNamesDiffer(text, t)) ||
    (given.length >= TYPO_MIN_LENGTH && normalizedTargets.some((t) => isTypoOf(given, t)));
  return { ok: near, typo: near };
}

function checkMultipleChoice(e: ExerciseOf<'mc'>, optionIndex: number): AnswerResult {
  return { ok: optionIndex === e.answerIndex, correctAnswer: correctAnswerOf(e) };
}

function checkOrder(e: ExerciseOf<'order'>, words: readonly string[]): AnswerResult {
  const ok = normalizeText(words.join(' ')) === normalizeText(e.en);
  return { ok, correctAnswer: e.en };
}

function checkWrite(e: ExerciseOf<'write'>, text: string): AnswerResult {
  // Corregir un trozo propio es escribirlo bien: una errata sería el mismo error.
  if (e.fix) return { ok: fixesMistake(text, e.en), correctAnswer: e.en };
  const { ok, typo } = compareTolerant(text, [e.en, ...e.alternatives]);
  return { ok, correctAnswer: e.en, ...(typo ? { typo } : {}) };
}

function checkMatch(e: ExerciseOf<'match'>, mistakes: number): AnswerResult {
  return {
    ok: mistakes <= MATCH_MAX_MISTAKES,
    correctAnswer: correctAnswerOf(e),
    ...(mistakes > 0 ? { mistakes } : {}),
  };
}

function checkListen(e: ExerciseOf<'listen'>, text: string): AnswerResult {
  const { ok, typo } = compareTolerant(text, [e.en]);
  return { ok, correctAnswer: e.en, translation: e.es, ...(typo ? { typo } : {}) };
}

/**
 * Hablar se evalúa por inteligibilidad: se acepta si el parecido llega al mínimo o si lo único que
 * cambia son sustituciones de sonido típicas de hispanohablantes (ver `sounds.ts`). Un solo sonido
 * no reprueba una frase de 3 palabras o más, y al fallar se nombra la palabra que no coincidió.
 */
function checkSpeak(e: ExerciseOf<'speak'>, heard: readonly string[]): AnswerResult {
  const scores = heard.map((h) => similarity(h, e.en));
  const best = Math.max(0, ...scores);
  const judged = heard.map((h) => judgeSpeech(h, e.en));
  const byRule = judged.some((j) => j?.accepted && !j.hint);
  const byWarnedRule = judged.some((j) => j?.accepted && j.hint);
  const similar = best >= SPEAK_PASS_SIMILARITY;
  const ok = similar || byRule || byWarnedRule;
  // El aviso sale de la misma alternativa que decidió el resultado: la que se aceptó por regla, la
  // más parecida si pasó por parecido, o la primera con pista si falló.
  const decisive =
    judged.find((j) => j?.accepted) ??
    (similar ? judged[scores.indexOf(best)] : judged.find((j) => j?.hint));
  const soundHint: SoundHint | undefined = decisive?.hint;
  return {
    ok,
    correctAnswer: e.en,
    ...(similar ? { pronunciation: Math.round(best * 100) } : {}),
    ...(!ok && heard[0] ? { heard: heard[0] } : {}),
    ...(soundHint && !(ok && soundHint.kind === 'word') ? { soundHint } : {}),
  };
}

/** Qué corregir en el segundo intento de hablar. */
export type SpeakRetry =
  | SoundHint
  /** Una palabra de la frase que no se oyó, sin saber qué se dijo en su lugar. */
  | { kind: 'missing'; expected: string }
  /** No se reconoció nada de la frase, o solo sobraron palabras: no hay cuál nombrar. */
  | { kind: 'unclear' };

/**
 * ¿Merece esta respuesta un segundo intento antes de mostrar el resultado? Sí si se dijo con voz y
 * falla, y también si pasa pero con un sonido que confunde. Nulo si no (o si no es hablar con voz).
 */
export function speakRetryOf(exercise: Exercise, answer: Answer): SpeakRetry | null {
  if (exercise.type !== 'speak' || answer.type !== 'speak') return null;
  const { ok, soundHint } = checkSpeak(exercise, answer.heard);
  if (soundHint && soundHint.kind !== 'word') return soundHint;
  if (ok) return null;
  // Sin las mismas palabras en número no hay pareja a pareja: se busca la primera que no se oyó en
  // la alternativa más parecida. Cada palabra oída cuenta una sola vez.
  const closest = [...answer.heard].sort(
    (a, b) => similarity(b, exercise.en) - similarity(a, exercise.en),
  )[0];
  const said = normalizeText(closest ?? '').split(' ');
  const expected = normalizeText(exercise.en).split(' ');
  const missing = expected.filter((word) => {
    const at = said.findIndex((h) => {
      const kind = h === word ? null : substitutionOf(h, word);
      return h === word || (kind !== null && ACCEPTED_SUBSTITUTIONS.includes(kind));
    });
    if (at >= 0) said.splice(at, 1);
    return at < 0;
  });
  const [first] = missing;
  if (first === undefined || missing.length === expected.length) return { kind: 'unclear' };
  return soundHint ?? { kind: 'missing', expected: first };
}

/**
 * Comprueba la respuesta a un ejercicio. Si el tipo de la respuesta no corresponde al del
 * ejercicio no acierta (nunca lanza): la interfaz es la que debe enviar el tipo correcto.
 */
export function checkAnswer(exercise: Exercise, answer: Answer): AnswerResult {
  const wrong: AnswerResult = { ok: false, correctAnswer: correctAnswerOf(exercise) };
  switch (exercise.type) {
    case 'mc':
      return answer.type === 'mc' ? checkMultipleChoice(exercise, answer.optionIndex) : wrong;
    case 'order':
      return answer.type === 'order' ? checkOrder(exercise, answer.words) : wrong;
    case 'write':
      return answer.type === 'write' ? checkWrite(exercise, answer.text) : wrong;
    case 'match':
      return answer.type === 'match' ? checkMatch(exercise, answer.mistakes) : wrong;
    case 'listen':
      return answer.type === 'listen' ? checkListen(exercise, answer.text) : wrong;
    case 'speak':
      if (answer.type === 'speak') return checkSpeak(exercise, answer.heard);
      if (answer.type === 'speak-skipped')
        return { ok: true, skipped: true, correctAnswer: exercise.en };
      if (answer.type === 'speak-typed') {
        const ok =
          similarity(answer.text, exercise.en) >= SPEAK_TYPED_PASS_SIMILARITY ||
          onlyNamesDiffer(answer.text, exercise.en);
        return { ok, correctAnswer: exercise.en };
      }
      return wrong;
  }
}
