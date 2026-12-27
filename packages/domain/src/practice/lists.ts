import {
  listeningExercises,
  readingExercises,
  type Course,
  type Exercise,
  type ExerciseSkill,
  type ReadingText,
  type UnitWithListening,
} from '@linguapop/content';
import {
  WORD_EXERCISE_PREFIX,
  examReinforce,
  skillOf,
  toReinforce,
  type ProgressState,
  type ReinforceReason,
  type Skill,
} from '../progress';
import type { ExamScores, Random } from '../ports';
import type { DayKey } from '../streak';
import { shuffle } from '../random';
import { isUnitComplete, isUnitUnlocked } from './unlock';

export type PracticeInput = {
  units: Course['units'];
  progress: Pick<ProgressState, 'errors' | 'weak' | 'words' | 'lessonsDone' | 'reviews'> &
    Partial<Pick<ProgressState, 'summaryMistakes'>>;
  random: Random;
  /** Textos de «Lectura corta»: sus preguntas también se repasan. */
  readings?: readonly ReadingText[];
  /**
   * Unidades del paquete de cada nivel abierto (currículo nuevo), cada paquete en su orden: sus
   * ejercicios también se repasan. Una unidad o un ejercicio con id que ya está en `units` no se repite.
   */
  levelUnits?: ReadonlyArray<readonly UnitWithListening[]>;
};

/** Cuántos ejercicios arma cada modo (reglas de la versión heredada). */
export const REVIEW_SIZE = 12;
export const DAILY_REVIEW_SIZE = 12;
export const PERSONALIZED_SIZE = 10;
export const PERSONALIZED_WEAK_MAX = 10;
export const PERSONALIZED_WORDS_MAX = 3;
export const TIMED_SIZE = 40;
export const TIMED_SECONDS = 90;
export const PLACEMENT_SIZE = 12;
export const REINFORCE_SIZE = 12;

const WORD_TIP = 'Palabra que te costó en una llamada con Nova.';
const WORD_TIP_EN = 'A word you struggled with in a call with Nova.';

/** Ejercicios de una palabra a mejorar: decirla y escucharla. Comparten el id `w-palabra`. */
function wordExercise(word: string, type: 'speak' | 'listen', es: string): Exercise {
  return {
    id: `${WORD_EXERCISE_PREFIX}${word}`,
    type,
    en: word,
    es,
    tip: WORD_TIP,
    tipEn: WORD_TIP_EN,
  };
}

/**
 * Ejercicios no retirados del curso de siempre y, después, de los paquetes de niveles, sin repetir
 * unidad ni ejercicio. Con `onlyOpen`, solo los de unidades abiertas: cada paquete se abre por su
 * propio orden, no por la última unidad del curso de siempre.
 */
function courseExercises(input: PracticeInput, onlyOpen: boolean): Exercise[] {
  const { lessonsDone } = input.progress;
  const v1 = new Set(input.units.map((u) => u.id));
  const seen = new Set<string>();
  const out: Exercise[] = [];
  const groups = [input.units, ...(input.levelUnits ?? [])];
  groups.forEach((units, g) => {
    for (const u of units) {
      if (g > 0 && v1.has(u.id)) continue;
      if (onlyOpen && !isUnitUnlocked(units, lessonsDone, u.id)) continue;
      for (const e of u.exercises) {
        if (e.retired || seen.has(e.id)) continue;
        seen.add(e.id);
        out.push(e);
      }
    }
  });
  return out;
}

/**
 * Las preguntas de los clips y videos de los paquetes. Una unidad que también está en el curso de siempre
 * no se salta aquí: sus clips y videos solo vienen en el paquete.
 */
const listeningQuestions = (input: PracticeInput): Exercise[] =>
  (input.levelUnits ?? []).flatMap((units) => units.flatMap(listeningExercises));

/** Los errores de resúmenes como ejercicios: escribir bien el trozo que falló. */
const summaryExercises = (input: PracticeInput): Exercise[] =>
  Object.entries(input.progress.summaryMistakes ?? {}).map(([id, { wrong, correct }]) => ({
    id,
    type: 'write',
    es: wrong,
    fix: wrong,
    en: correct,
    alternatives: [],
  }));

function exerciseIndex(input: PracticeInput): Map<string, Exercise> {
  const index = new Map<string, Exercise>();
  for (const e of courseExercises(input, false)) index.set(e.id, e);
  for (const text of input.readings ?? []) {
    for (const e of readingExercises(text)) index.set(e.id, e);
  }
  for (const e of listeningQuestions(input)) index.set(e.id, e);
  for (const e of summaryExercises(input)) index.set(e.id, e);
  return index;
}

/** Textos de lectura abiertos: los de las unidades ya completas, cuyas palabras ya se enseñaron. */
export function unlockedReadings(input: PracticeInput): ReadingText[] {
  return (input.readings ?? []).filter((text) => {
    const unit = input.units.find((u) => u.id === text.unitId);
    return unit !== undefined && isUnitComplete(unit, input.progress.lessonsDone);
  });
}

/** Ejercicios de las unidades abiertas que no se han descartado. */
function unlockedExercises(input: PracticeInput): Exercise[] {
  return courseExercises(input, true);
}

const RECALL_PROMPT = /^¿Cómo se dice "(.+)"\?$/;

/** En el repaso se recuerda en vez de reconocer: «¿Cómo se dice "X"?» se escribe, sin opciones. */
export function toRecallExercise(e: Exercise): Exercise {
  if (e.type !== 'mc') return e;
  const es = RECALL_PROMPT.exec(e.prompt.trim())?.[1];
  const answer = e.options[e.answerIndex]?.text;
  if (!es || !answer) return e;
  const recall: Exercise = { id: e.id, type: 'write', es, en: answer, alternatives: [] };
  if (e.tip !== undefined) recall.tip = e.tip;
  if (e.tipEn !== undefined) recall.tipEn = e.tipEn;
  return recall;
}

/** Emparejar (solo reconocer) va al final de la sesión; el resto conserva su orden. */
export function recognitionLast(list: Exercise[]): Exercise[] {
  return [...list.filter((e) => e.type !== 'match'), ...list.filter((e) => e.type === 'match')];
}

const forRecall = (list: Exercise[]): Exercise[] => recognitionLast(list.map(toRecallExercise));

/** Repaso de errores: los ejercicios fallados y las palabras a mejorar, mezclados. */
export function buildReviewList(input: PracticeInput): Exercise[] {
  const index = exerciseIndex(input);
  const items: Exercise[] = [];
  for (const id of input.progress.errors) {
    const e = index.get(id);
    if (e) items.push(e);
  }
  for (const word of Object.keys(input.progress.words)) {
    items.push(wordExercise(word, 'speak', 'Palabra para mejorar'));
    items.push(wordExercise(word, 'listen', 'Palabra para mejorar'));
  }
  return forRecall(shuffle(items, input.random).slice(0, REVIEW_SIZE));
}

/** Refuerzo: errores y los de más fallos de unidades abiertas (de la habilidad si el motivo lo es), hasta 12. */
export function buildReinforceList(
  input: PracticeInput,
  reason: ReinforceReason['reason'],
  skill?: Skill,
): Exercise[] {
  const index = new Map(courseExercises(input, true).map((e) => [e.id, e]));
  const weakIds = Object.entries(input.progress.weak)
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id);
  const seen = new Set<string>();
  const items: Exercise[] = [];
  for (const id of [...input.progress.errors, ...weakIds]) {
    const e = index.get(id);
    if (!e || seen.has(id)) continue;
    if (reason === 'skill' && skill && skillOf(e.type) !== skill) continue;
    seen.add(id);
    items.push(e);
  }
  return forRecall(items.slice(0, REINFORCE_SIZE));
}

/**
 * Refuerzo de una habilidad en un nivel: lo que `toReinforce` lista de esa habilidad en las unidades
 * del paquete, hasta 12. Sin pasar a recordar: un ejercicio de escucha o de habla sigue siéndolo.
 */
export function buildLevelReinforceList(
  units: Course['units'],
  progress: Pick<ProgressState, 'reviews' | 'errors' | 'speakTyped' | 'lessonsDone'>,
  skill: ExerciseSkill,
): Exercise[] {
  return toReinforce(units, progress, skill)
    .map((i) => i.exercise)
    .slice(0, REINFORCE_SIZE);
}

/** Refuerzo tras reprobar el examen: justo lo que lista `examReinforce`, sin pasar a recordar. */
export function buildExamReinforceList(
  units: Course['units'],
  progress: Pick<ProgressState, 'reviews' | 'errors' | 'speakTyped' | 'lessonsDone'>,
  scores: ExamScores,
  speak: boolean,
): Exercise[] {
  return examReinforce(units, progress, scores, { speak }).map((i) => i.exercise);
}

/** Ejercicios vencidos (hoy o antes) de unidades abiertas, del vencimiento más antiguo al más nuevo. */
function dueExercises(input: PracticeInput, today: DayKey): Exercise[] {
  const index = exerciseIndex(input);
  const open = new Set([
    ...unlockedExercises(input).map((e) => e.id),
    ...unlockedReadings(input)
      .flatMap(readingExercises)
      .map((e) => e.id),
    // Solo vence lo ya respondido, y un clip se responde cuando está abierto.
    ...listeningQuestions(input).map((e) => e.id),
    ...summaryExercises(input).map((e) => e.id),
  ]);
  return Object.entries(input.progress.reviews)
    .filter(([id, slot]) => slot.due <= today && open.has(id) && index.has(id))
    .sort((a, b) => (a[1].due < b[1].due ? -1 : a[1].due > b[1].due ? 1 : a[0] < b[0] ? -1 : 1))
    .map(([id]) => index.get(id)!);
}

/** «Repaso de hoy»: lo vencido, lo más atrasado primero. */
export function buildDailyReviewList(input: PracticeInput, today: DayKey): Exercise[] {
  return forRecall(dueExercises(input, today).slice(0, DAILY_REVIEW_SIZE));
}

/**
 * Repaso extra para reparar la racha cuando no hay nada vencido: ejercicios de las lecciones ya
 * hechas (de unidades abiertas), mezclados, hasta 12. Sin ninguna lección hecha, vacío.
 */
export function buildStreakRepairList(input: PracticeInput): Exercise[] {
  const { lessonsDone } = input.progress;
  const done = new Set(
    [input.units, ...(input.levelUnits ?? [])].flatMap((units) =>
      units.flatMap((u) =>
        u.lessons.slice(0, lessonsDone[u.id] ?? 0).flatMap((l) => l.exerciseIds),
      ),
    ),
  );
  const pool = unlockedExercises(input).filter((e) => done.has(e.id));
  return forRecall(shuffle(pool, input.random).slice(0, DAILY_REVIEW_SIZE));
}

/** Cuántos ejercicios vencidos hay en total (el contador de la tarjeta). */
export function dailyReviewCount(input: PracticeInput, today: DayKey): number {
  return dueExercises(input, today).length;
}

/** Práctica personalizada: lo más débil primero y, si sobra sitio, ejercicios de las unidades abiertas. */
export function buildPersonalizedList(input: PracticeInput): Exercise[] {
  const index = exerciseIndex(input);
  const weakest = Object.entries(input.progress.weak)
    .sort((a, b) => b[1] - a[1])
    .slice(0, PERSONALIZED_WEAK_MAX)
    .map(([id]) => index.get(id))
    .filter((e): e is Exercise => e !== undefined);
  const words = Object.keys(input.progress.words)
    .slice(0, PERSONALIZED_WORDS_MAX)
    .map((w) => wordExercise(w, 'speak', 'Palabra débil'));
  const chosen = [...weakest, ...words];
  const used = new Set(chosen.map((e) => e.id));
  const pool = unlockedExercises(input).filter((e) => !used.has(e.id));
  const list = [...chosen, ...shuffle(pool, input.random)].slice(0, PERSONALIZED_SIZE);
  return shuffle(list, input.random);
}

/** Desafío cronometrado: ejercicios rápidos (sin emparejar ni hablar) de las unidades abiertas. */
export function buildTimedList(input: PracticeInput): Exercise[] {
  const quick = unlockedExercises(input).filter((e) =>
    ['mc', 'write', 'order', 'listen'].includes(e.type),
  );
  return shuffle(quick, input.random).slice(0, TIMED_SIZE);
}

/** Prueba de nivel de una unidad: sin ejercicios de hablar. */
export function buildPlacementList(input: PracticeInput, unitId: string): Exercise[] {
  const unit = input.units.find((u) => u.id === unitId);
  if (!unit) return [];
  const exercises = unit.exercises.filter((e) => e.type !== 'speak' && !e.retired);
  return shuffle(exercises, input.random).slice(0, PLACEMENT_SIZE);
}
