import {
  LEVELS,
  clipExercises,
  videoExercises,
  type Clip,
  type Course,
  type Exercise,
  type Lesson,
  type Level,
  type Unit,
  type UnitWithListening,
  type Video,
} from '@linguapop/content';
import { isUnitComplete, isUnitUnlocked } from '../practice';
import { freeReview, levelView } from '../progress/levels';

/**
 * Estado de una lección en el camino: `done` ya hecha (se puede repetir), `current` la siguiente
 * por hacer, `open` cerrada por el orden pero jugable en repaso libre y `locked` todavía cerrada.
 */
export type LessonStatus = 'done' | 'current' | 'open' | 'locked';

/** Estado del cofre de una unidad: cerrado hasta completarla, listo para abrir, o ya abierto. */
export type ChestStatus = 'locked' | 'ready' | 'opened';

export type PathLesson = { lesson: Lesson; status: LessonStatus };

/**
 * Un clip en el camino: se abre al completar la lección que lo precede y no frena la siguiente. Queda
 * `done` al responder todas sus preguntas, acertadas o no.
 */
export type PathClip = { clip: Clip; status: 'open' | 'done' | 'locked' };

/**
 * Un video en el camino: siempre abierto, porque suma y no frena nada. `prepared` dice si ya se hizo la
 * lección que lo prepara.
 */
export type PathVideo = { video: Video; status: 'open' | 'done'; prepared: boolean };

export type PathUnit = {
  unit: Unit;
  unlocked: boolean;
  complete: boolean;
  lessons: PathLesson[];
  /** Los clips de la unidad, en orden; van tras la lección `afterLessonId`. */
  clips: PathClip[];
  /** Los videos de la unidad, en orden; también van tras `afterLessonId`. */
  videos: PathVideo[];
  chest: ChestStatus;
};

/** Lo que se necesita del progreso para dibujar el camino. */
export type PathProgress = {
  lessonsDone: Readonly<Record<string, number>>;
  chestsOpened: readonly string[];
  /** Con los ejercicios ya respondidos; sin él ningún clip sale hecho. */
  reviews?: Readonly<Record<string, unknown>>;
};

/** Opciones del camino: `open` (repaso libre tras C2) abre todo lo que el orden cierra. */
export type PathOptions = { open?: boolean };

/**
 * El camino de aprendizaje: las unidades en orden, con cada lección abierta o cerrada según lo
 * hecho y el cofre de cada unidad. Una unidad se abre al completar la anterior. Con `open`, `done`,
 * `current` y el cofre siguen la regla normal y lo que esta cierra queda `open`.
 */
export function learningPath(
  units: readonly UnitWithListening[],
  progress: PathProgress,
  options: PathOptions = {},
): PathUnit[] {
  const closed: LessonStatus = options.open ? 'open' : 'locked';
  return units.map((unit) => {
    const inOrder = isUnitUnlocked(units, progress.lessonsDone, unit.id);
    const done = progress.lessonsDone[unit.id] ?? 0;
    const complete = isUnitComplete(unit, progress.lessonsDone);
    const lessons = unit.lessons.map((lesson, i): PathLesson => ({
      lesson,
      status: !inOrder ? closed : i < done ? 'done' : i === done ? 'current' : closed,
    }));
    const answered = (questions: readonly Exercise[]) =>
      questions.length > 0 && questions.every((e) => progress.reviews?.[e.id]);
    const clips = (unit.clips ?? []).map((clip): PathClip => {
      const before = lessons.find((l) => l.lesson.id === clip.afterLessonId);
      if (!options.open && before?.status !== 'done') return { clip, status: 'locked' };
      return { clip, status: answered(clipExercises(clip)) ? 'done' : 'open' };
    });
    const videos = (unit.videos ?? []).map((video): PathVideo => ({
      video,
      status: answered(videoExercises(video)) ? 'done' : 'open',
      prepared: lessons.some((l) => l.lesson.id === video.afterLessonId && l.status === 'done'),
    }));
    const chest: ChestStatus = progress.chestsOpened.includes(unit.id)
      ? 'opened'
      : inOrder && complete
        ? 'ready'
        : 'locked';
    return {
      unit,
      unlocked: inOrder || options.open === true,
      complete,
      lessons,
      clips,
      videos,
      chest,
    };
  });
}

/** Nova solo contesta cuando se terminó la primera unidad. */
export function isNovaUnlocked(
  units: Course['units'],
  lessonsDone: Readonly<Record<string, number>>,
): boolean {
  const first = units[0];
  return first !== undefined && isUnitComplete(first, lessonsDone);
}

/**
 * Nova con el currículo nuevo: contesta tras la primera unidad de A1 o con un nivel aprobado. `topics` son los de los
 * niveles alcanzados y, en TU NIVEL, los de sus unidades abiertas (todas en repaso libre). Un paquete que aún no está
 * en memoria no aporta temas.
 */
export function novaInLevels<T extends { unitId: string }>(
  packs: Partial<Record<Level, { units: readonly Unit[]; dialogues: readonly T[] }>>,
  progress: { lessonsDone: Readonly<Record<string, number>>; levelsPassed: Level[] },
): { open: boolean; topics: T[] } {
  const { lessonsDone, levelsPassed } = progress;
  const open = levelsPassed.length > 0 || isNovaUnlocked([...(packs.A1?.units ?? [])], lessonsDone);
  if (!open) return { open, topics: [] };
  const topics = LEVELS.flatMap((level) => {
    const pack = packs[level];
    const view = levelView(progress, level);
    if (!pack || view === 'locked') return [];
    if (view === 'reached' || freeReview(progress)) return [...pack.dialogues];
    return pack.dialogues.filter((d) => isUnitUnlocked(pack.units, lessonsDone, d.unitId));
  });
  return { open, topics };
}
