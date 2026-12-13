import { LEVELS, type Level } from '@linguapop/content';
import type { ProgressState } from './state';

type Passed = Pick<ProgressState, 'levelsPassed'>;

/** Cómo se ve un mundo en el mapa: alcanzado (aprobado o por debajo de uno aprobado), TU NIVEL o cerrado. */
export type LevelView = 'reached' | 'current' | 'locked';

/** TU NIVEL: el siguiente al más alto aprobado; A1 si no hay ninguno; C2 si ya se aprobó C2. */
export function currentLevel(state: Passed): Level {
  return LEVELS[Math.min(topPassed(state) + 1, LEVELS.length - 1)]!;
}

/** Posición del nivel más alto aprobado en `LEVELS`, o -1 si no hay ninguno. */
function topPassed(state: Passed): number {
  return Math.max(-1, ...state.levelsPassed.map((l) => LEVELS.indexOf(l)));
}

/** Alcanzado: aprobado o por debajo del más alto aprobado (FR-45), aunque no se aprobara uno a uno. */
function reached(state: Passed, level: Level): boolean {
  return LEVELS.indexOf(level) <= topPassed(state);
}

/** Repaso libre: con C2 aprobado no queda nivel nuevo y todas las lecciones de los mundos se abren. */
export function freeReview(state: Passed): boolean {
  return state.levelsPassed.includes('C2');
}

/** Niveles cuyo paquete se baja: los alcanzados (para volver sin red) y TU NIVEL, en orden. */
export function downloadLevels(state: Passed): Level[] {
  const current = currentLevel(state);
  return LEVELS.filter((l) => l === current || reached(state, l));
}

/** Estado de un mundo en el mapa; TU NIVEL gana a alcanzado (C2 aprobado sigue siendo TU NIVEL). */
export function levelView(state: Passed, level: Level): LevelView {
  if (level === currentLevel(state)) return 'current';
  return reached(state, level) ? 'reached' : 'locked';
}

/** Nivel alcanzado inmediatamente inferior a `level` («Ir a un nivel anterior»), o `null` si no hay. */
export function previousLevel(state: Passed, level: Level): Level | null {
  const below = LEVELS[LEVELS.indexOf(level) - 1];
  return below && reached(state, below) ? below : null;
}
