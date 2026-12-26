import { Navigate, useLocation } from 'react-router';
import { useLesson } from '../../composition/context';
import { isPrepPath } from '../exam/modo';
import { SessionView } from '../lesson/SessionView';
import { LEARN_PATH } from './PracticeScreen';

/**
 * Sesión de práctica: `PracticeScreen` la arma e inicia en el almacén antes de llegar aquí.
 * Sin sesión en curso ni fallo que mostrar (por ejemplo, al recargar), se vuelve a Practicar.
 * La sesión se cierra al terminar o al abrir Practicar, no al desmontar: con `StrictMode` el
 * montaje se repite y cerrarla ahí echaría al estudiante de su propia sesión.
 * Una prueba de nivel lanzada desde Aprender llega con `{ exitTo: '/aprender' }` en el estado de la
 * ruta y vuelve allí al terminar, cerrar o abandonar (también por el respaldo de arriba, que al
 * abortar la sesión se adelanta a la navegación de salida); un refuerzo abierto desde la preparación del examen vuelve a
 * ella (`/mundo/A1/preparacion`); cualquier otro valor vuelve a Practicar.
 */
export function PracticeSessionScreen() {
  const state = useLocation().state as { exitTo?: unknown } | null;
  const asked = state?.exitTo;
  const exitTo = asked === LEARN_PATH || isPrepPath(asked) ? asked : '/practicar';
  const active = useLesson(
    (s) => s.failure !== null || (s.lesson !== null && s.lesson.phase !== 'aborted'),
  );
  if (!active) return <Navigate to={exitTo} replace />;
  return <SessionView exitTo={exitTo} />;
}
