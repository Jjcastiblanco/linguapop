import type { Level, Unit } from '@linguapop/content';
import { useRef } from 'react';
import { Navigate, useParams } from 'react-router';
import { useWorldPack } from '../learn/useWorldPack';
import { PlayLesson } from './LessonScreen';

/**
 * Lección del currículo nuevo (`/mundo/:level/leccion/:unitId/:lessonId`): se juega con el motor de
 * siempre tomando unidad, ejercicios, regla de apertura y glosario del paquete guardado del nivel,
 * y al terminar vuelve al mundo. Una lección cerrada o que no está en el paquete vuelve al mundo.
 */
export function WorldLessonScreen() {
  const world = useWorldPack(useParams().level);
  if (world.kind === 'wait') return null;
  if (world.kind === 'leave') return <Navigate to="/aprender" replace />;
  // Otro nivel en la misma pantalla vuelve a fijar sus unidades.
  return <PinnedLesson key={world.level} level={world.level} units={world.pack.units} />;
}

/** Fija las unidades del momento de abrir: si llega una versión nueva a mitad, la sesión sigue. */
function PinnedLesson({ level, units }: { level: Level; units: readonly Unit[] }) {
  const pinned = useRef(units);
  return <PlayLesson units={pinned.current} exitTo={`/mundo/${level}`} level={level} />;
}
