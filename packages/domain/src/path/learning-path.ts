import { LEVELS, type Course, type Lesson, type Level, type Unit } from '@linguapop/content';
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

export type PathUnit = {
  unit: Unit;
  unlocked: boolean;
  complete: boolean;
  lessons: PathLesson[];
  chest: ChestStatus;
};

/** Lo que se necesita del progreso para dibujar el camino. */
export type PathProgress = {
  lessonsDone: Readonly<Record<string, number>>;
  chestsOpened: readonly string[];
};

/** Opciones del camino: `open` (repaso libre tras C2) abre todo lo que el orden cierra. */
export type PathOptions = { open?: boolean };

/**
 * El camino de aprendizaje: las unidades en orden, con cada lección abierta o cerrada según lo
 * hecho y el cofre de cada unidad. Una unidad se abre al completar la anterior. Con `open`, `done`,
 * `current` y el cofre siguen la regla normal y lo que esta cierra queda `open`.
 */
export function learningPath(
  units: Course['units'],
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
    const chest: ChestStatus = progress.chestsOpened.includes(unit.id)
      ? 'opened'
      : inOrder && complete
        ? 'ready'
        : 'locked';
    return { unit, unlocked: inOrder || options.open === true, complete, lessons, chest };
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
