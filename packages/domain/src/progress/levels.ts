import { LEVELS, type Level } from '@linguapop/content';
import type { ProgressState } from './state';

type Passed = Pick<ProgressState, 'levelsPassed'>;

/** Cómo se ve un mundo en el mapa: alcanzado (aprobado), TU NIVEL o cerrado. */
export type LevelView = 'reached' | 'current' | 'locked';

/** TU NIVEL: el siguiente al más alto aprobado; A1 si no hay ninguno; C2 si ya se aprobó C2. */
export function currentLevel(state: Passed): Level {
  const top = Math.max(-1, ...state.levelsPassed.map((l) => LEVELS.indexOf(l)));
  return LEVELS[Math.min(top + 1, LEVELS.length - 1)]!;
}

/** Repaso libre: con C2 aprobado no queda nivel nuevo y todas las lecciones de los mundos se abren. */
export function freeReview(state: Passed): boolean {
  return state.levelsPassed.includes('C2');
}

/** Niveles cuyo paquete se baja: los aprobados (para volver sin red) y TU NIVEL, en orden. */
export function downloadLevels(state: Passed): Level[] {
  const current = currentLevel(state);
  return LEVELS.filter((l) => l === current || state.levelsPassed.includes(l));
}

/** Estado de un mundo en el mapa; TU NIVEL gana a alcanzado (C2 aprobado sigue siendo TU NIVEL). */
export function levelView(state: Passed, level: Level): LevelView {
  if (level === currentLevel(state)) return 'current';
  return state.levelsPassed.includes(level) ? 'reached' : 'locked';
}

/** Nivel aprobado inmediatamente inferior a `level` («Ir a un nivel anterior»), o `null` si no hay. */
export function previousLevel(state: Passed, level: Level): Level | null {
  const rank = LEVELS.indexOf(level);
  for (let i = rank - 1; i >= 0; i--) {
    const l = LEVELS[i]!;
    if (state.levelsPassed.includes(l)) return l;
  }
  return null;
}
