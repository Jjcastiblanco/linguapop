import type { Lesson, Unit } from '@linguapop/content';
import { exercisesOfLesson } from '../lesson/lesson-list';
import type { ProgressState } from './state';

/**
 * Avance de una lección (0–100): de sus ejercicios (sin retirados) ya respondidos (con lugar en el
 * calendario de repaso), los que no tienen error pendiente. Un ejercicio omitido (sin micrófono)
 * no tiene lugar y no cuenta. Fallar uno en el repaso lo baja; acertarlo en el repaso lo devuelve.
 * 0 si aún no hay respondidos. Puro.
 */
export function lessonPercent(
  unit: Unit,
  lesson: Lesson,
  progress: Pick<ProgressState, 'reviews' | 'errors'>,
): number {
  const answered = exercisesOfLesson(unit, lesson).filter((e) => progress.reviews[e.id]);
  if (answered.length === 0) return 0;
  const pending = new Set(progress.errors);
  const known = answered.filter((e) => !pending.has(e.id)).length;
  return Math.round((100 * known) / answered.length);
}
