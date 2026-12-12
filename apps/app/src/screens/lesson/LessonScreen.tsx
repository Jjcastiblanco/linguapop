import { taughtThrough, type Level, type Unit } from '@linguapop/content';
import {
  currentHearts,
  dayKey,
  exercisesOfLesson,
  freeReview,
  isLessonUnlocked,
} from '@linguapop/domain';
import { useEffect, useMemo } from 'react';
import { Navigate, useParams } from 'react-router';
import { useProgress, useServices } from '../../composition/context';
import { SessionView } from './SessionView';

/** Pantalla de lección del curso de siempre: arma la sesión de la lección de la ruta. */
export function LessonScreen() {
  const { composition } = useServices();
  return <PlayLesson units={composition.course.units} exitTo="/aprender" />;
}

type PlayLessonProps = {
  /** Unidades donde se busca la lección de la ruta (el curso de siempre o un paquete de nivel). */
  units: readonly Unit[];
  /** Adónde se vuelve al terminar o salir, y adónde se redirige si la lección no se puede jugar. */
  exitTo: string;
  /**
   * Nivel del mundo desde el que se juega (currículo nuevo): va en el evento de la sesión y la
   * lección solo se aprueba con 80 %. Sin nivel, las reglas del curso de siempre.
   */
  level?: Level;
};

/**
 * Juega la lección `:unitId/:lessonId` de la ruta buscándola en `units`, con el motor de siempre, y
 * la muestra con `SessionView`. La regla de apertura y el glosario salen de las mismas unidades.
 */
export function PlayLesson({ units, exitTo, level }: PlayLessonProps) {
  const { unitId, lessonId } = useParams();
  const { composition, lesson: sessionStore } = useServices();
  const progress = useProgress((s) => s.progress);

  const unit = units.find((u) => u.id === unitId);
  const lessonDef = unit?.lessons.find((l) => l.id === lessonId);
  // Una lección cerrada no se abre por URL: el camino la deja bloqueada y aquí tampoco se juega.
  // En repaso libre (C2 aprobado) toda lección de un mundo se abre; la adelantada es repetición.
  const inOrder =
    unit !== undefined &&
    lessonDef !== undefined &&
    isLessonUnlocked(units, progress.lessonsDone, unit.id, lessonDef.id);
  const unlocked =
    inOrder ||
    (unit !== undefined &&
      lessonDef !== undefined &&
      isLessonUnlocked(units, progress.lessonsDone, unit.id, lessonDef.id, {
        open: level !== undefined && freeReview(progress),
      }));
  const exercises = useMemo(
    () => (unit && lessonDef ? exercisesOfLesson(unit, lessonDef) : []),
    [unit, lessonDef],
  );

  // Se empieza una sola vez al abrir la pantalla; al salir se cierra la sesión.
  useEffect(() => {
    if (!unlocked || !unit || !lessonDef || exercises.length === 0) return;
    const state = sessionStore.getState();
    const today = dayKey(composition.clock.now(), progress.settings.timeZone);
    const done = progress.lessonsDone[unit.id] ?? 0;
    state.start({
      mode: 'lesson',
      exercises,
      unitId: unit.id,
      lessonId: lessonDef.id,
      ...(level ? { level } : {}),
      plan: progress.settings.plan,
      hearts: currentHearts(progress, today),
      isReplay: !inOrder || unit.lessons.indexOf(lessonDef) < done,
    });
    return () => sessionStore.getState().clear();
    // La sesión se arma con el progreso del momento de abrir; no debe reiniciarse al registrar eventos.
  }, [unit, lessonDef, exercises]);

  if (!unlocked || !unit || !lessonDef || exercises.length === 0)
    return <Navigate to={exitTo} replace />;
  return (
    <SessionView
      unit={unit}
      exitTo={exitTo}
      teach={lessonDef.teach}
      glossary={taughtThrough(units, lessonDef.id)}
    />
  );
}
