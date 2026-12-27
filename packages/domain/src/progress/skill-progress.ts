import {
  EXERCISE_SKILLS,
  SKILL_BY_TYPE,
  clipExercises,
  videoExercises,
  type Exercise,
  type ExerciseSkill,
  type UnitWithListening,
} from '@linguapop/content';
import { examMissing, gradedSkills } from '../exam';
import { exercisesOfLesson } from '../lesson/lesson-list';
import type { ExamScores } from '../ports';
import type { ProgressState } from './state';

/** Porcentaje mínimo por habilidad que pedirá el examen del nivel (marca de las barras). */
export const SKILL_PASS_PERCENT = 60;

/** Avance de una habilidad en un nivel. */
export type SkillBar = {
  /** Aprendidos sobre todos los ejercicios de la habilidad en las lecciones y clips del nivel (0–100). */
  percent: number;
  /** Ejercicios de la habilidad en las lecciones y clips del nivel (sin retirados). */
  total: number;
  /** Cuántos de ellos están aprendidos. */
  learned: number;
  /** Ya se respondió alguno de la habilidad (con lugar en el repaso o con error pendiente). */
  started: boolean;
  /** Está por debajo de `SKILL_PASS_PERCENT`. */
  weak: boolean;
};

export type SkillReport = Record<ExerciseSkill, SkillBar>;

type SkillProgress = Pick<ProgressState, 'reviews' | 'errors' | 'speakTyped'>;

/** Ejercicio de un nivel con la habilidad que trabaja (la del paquete o, si falta, la de su tipo). */
type LevelExercise = {
  exercise: Exercise;
  skill: ExerciseSkill;
  unitId: string;
  lesson: number;
  /** Es una pregunta de un clip o de un video. */
  clip?: true;
  /**
   * Es de un video: cuenta solo una vez respondida. Un video suma, y uno que YouTube retire no puede dejar
   * la barra sin llenar.
   */
  video?: true;
};

const skillOfExercise = (e: Exercise): ExerciseSkill => e.skill ?? SKILL_BY_TYPE[e.type];

/**
 * Ejercicios de las lecciones del nivel, en orden y sin repetir, con su unidad y lección. Las preguntas
 * de cada clip y video van tras su lección.
 */
function levelExercises(units: readonly UnitWithListening[]): LevelExercise[] {
  const seen = new Set<string>();
  const out: LevelExercise[] = [];
  for (const unit of units) {
    unit.lessons.forEach((lesson, i) => {
      for (const exercise of exercisesOfLesson(unit, lesson)) {
        if (seen.has(exercise.id)) continue;
        seen.add(exercise.id);
        out.push({ exercise, skill: skillOfExercise(exercise), unitId: unit.id, lesson: i });
      }
      for (const clip of unit.clips ?? []) {
        if (clip.afterLessonId !== lesson.id) continue;
        for (const exercise of clipExercises(clip)) {
          out.push({ exercise, skill: 'listen', unitId: unit.id, lesson: i, clip: true });
        }
      }
      for (const video of unit.videos ?? []) {
        if (video.afterLessonId !== lesson.id) continue;
        for (const exercise of videoExercises(video)) {
          out.push({
            exercise,
            skill: 'listen',
            unitId: unit.id,
            lesson: i,
            clip: true,
            video: true,
          });
        }
      }
    });
  }
  return out;
}

/**
 * Aprendido, la misma idea que el avance de la lección (`lessonPercent`): con lugar en el repaso y
 * sin error pendiente. Un ejercicio de hablar respondido escribiendo no cuenta como aprendido.
 */
function isLearned(item: LevelExercise, progress: SkillProgress, pending: Set<string>): boolean {
  const id = item.exercise.id;
  if (!progress.reviews[id] || pending.has(id)) return false;
  return !(item.skill === 'speak' && progress.speakTyped.includes(id));
}

/**
 * Avance de cada habilidad en un nivel: aprendidos sobre todos los ejercicios de esa habilidad en
 * sus lecciones y clips, así empieza en 0 % y se llena al avanzar. Un fallo en el repaso lo baja. El
 * porcentaje se redondea hacia abajo para que «60 %» siempre sea alcanzar la marca. Puro.
 */
export function skillReport(
  units: readonly UnitWithListening[],
  progress: SkillProgress,
): SkillReport {
  const pending = new Set(progress.errors);
  const items = levelExercises(units).filter(
    (i) => !i.video || progress.reviews[i.exercise.id] || pending.has(i.exercise.id),
  );
  const report = {} as SkillReport;
  for (const skill of EXERCISE_SKILLS) {
    const mine = items.filter((i) => i.skill === skill);
    const learned = mine.filter((i) => isLearned(i, progress, pending)).length;
    const percent = mine.length ? Math.floor((100 * learned) / mine.length) : 0;
    report[skill] = {
      percent,
      total: mine.length,
      learned,
      started: mine.some((i) => progress.reviews[i.exercise.id] || pending.has(i.exercise.id)),
      weak: percent < SKILL_PASS_PERCENT,
    };
  }
  return report;
}

/** Algo por reforzar: el ejercicio, el texto que lo nombra y por qué está en la lista. */
export type ReinforceItem = {
  exercise: Exercise;
  /** La frase o palabra en inglés que trabaja el ejercicio. */
  text: string;
  /**
   * `error`: fallado y pendiente; `voice`: de hablar, omitido o respondido escribiendo; `new`: aún no aprendido (solo en
   * los refuerzos del examen).
   */
  reason: 'error' | 'voice' | 'new';
};

/** La frase o palabra en inglés de un ejercicio, para la lista de qué reforzar. */
export function reinforceText(e: Exercise): string {
  switch (e.type) {
    case 'mc':
      return e.heard?.text ?? e.options[e.answerIndex]?.text ?? e.prompt;
    case 'match':
      return e.pairs[0]!.en;
    default:
      return e.en;
  }
}

/**
 * Qué reforzar de una habilidad en un nivel: sus ejercicios fallados y aún pendientes y, en habla,
 * también los de lecciones ya aprobadas que se omitieron (sin lugar en el repaso) o se respondieron
 * escribiendo («por practicar en voz alta»). Primero los fallados, en el orden del nivel. Puro.
 */
export function toReinforce(
  units: readonly UnitWithListening[],
  progress: SkillProgress & Pick<ProgressState, 'lessonsDone'>,
  skill: ExerciseSkill,
): ReinforceItem[] {
  const pending = new Set(progress.errors);
  const typed = new Set(progress.speakTyped);
  const mine = levelExercises(units).filter((i) => i.skill === skill);
  const item = (i: LevelExercise, reason: ReinforceItem['reason']): ReinforceItem => ({
    exercise: i.exercise,
    text: reinforceText(i.exercise),
    reason,
  });
  const errors = mine.filter((i) => pending.has(i.exercise.id)).map((i) => item(i, 'error'));
  if (skill !== 'speak') return errors;
  const voice = mine
    .filter((i) => !pending.has(i.exercise.id))
    .filter((i) => {
      const id = i.exercise.id;
      const lessonDone = i.lesson < (progress.lessonsDone[i.unitId] ?? 0);
      return typed.has(id) || (lessonDone && !progress.reviews[id]);
    })
    .map((i) => item(i, 'voice'));
  return [...errors, ...voice];
}

/** El primer refuerzo de cada texto, sin mirar mayúsculas ni espacios de los extremos. */
function distinctTexts(items: readonly ReinforceItem[]): ReinforceItem[] {
  const seen = new Set<string>();
  return items.filter((i) => {
    const key = i.text.trim().toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Refuerzos que se arman como máximo tras reprobar el examen. */
export const EXAM_REINFORCE_MAX = 3;

/**
 * Los refuerzos tras reprobar el examen de un nivel, hasta `EXAM_REINFORCE_MAX`: la lista que se ve y la práctica que se
 * abre. Salen de las habilidades que faltaron, de la nota más baja a la más alta (si solo faltó el total, de la de nota
 * más baja). Primero sus errores pendientes, sin completar con otros; sin ninguno, sus ejercicios aún no aprendidos, en
 * el orden del nivel. Dos ejercicios con el mismo texto cuentan como uno: sale el primero. Con `speak` en falso (sin
 * micrófono) se omite el habla. Puro.
 */
export function examReinforce(
  units: readonly UnitWithListening[],
  progress: SkillProgress & Pick<ProgressState, 'lessonsDone'>,
  scores: ExamScores,
  { speak = true }: { speak?: boolean } = {},
): ReinforceItem[] {
  const missing = examMissing(scores).skills;
  const lowest = gradedSkills(scores).sort((a, b) => (scores[a] as number) - (scores[b] as number));
  const skills: ExerciseSkill[] = (missing.length > 0 ? missing : lowest.slice(0, 1)).filter(
    (k) => speak || k !== 'speak',
  );
  const errors = skills.flatMap((k) =>
    toReinforce(units, progress, k).filter((i) => i.reason === 'error'),
  );
  if (errors.length > 0) return distinctTexts(errors).slice(0, EXAM_REINFORCE_MAX);
  const fresh = levelExercises(units)
    // Una pregunta de un clip sin responder se contesta tras oírlo, no suelta en un refuerzo.
    .filter((i) => !i.clip && skills.includes(i.skill) && !isLearned(i, progress, new Set()))
    .map((i): ReinforceItem => ({
      exercise: i.exercise,
      text: reinforceText(i.exercise),
      reason: 'new',
    }));
  return distinctTexts(fresh).slice(0, EXAM_REINFORCE_MAX);
}
