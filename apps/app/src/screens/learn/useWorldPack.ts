import { LEVELS, type Level, type LevelPack } from '@linguapop/content';
import { levelView } from '@linguapop/domain';
import { useCurriculumFlag, useLevelPacks, useProgress } from '../../composition/context';

/**
 * El paquete del nivel de la ruta `/mundo/:level`, si se puede abrir: interruptor encendido, nivel
 * aprobado o TU NIVEL, y listo en el dispositivo. `wait` mientras aún no se lee lo guardado (el
 * progreso o los paquetes, al recargar en un mundo); `leave` si no se puede abrir (se vuelve al mapa).
 */
export function useWorldPack(
  param: string | undefined,
): { kind: 'leave' } | { kind: 'wait' } | { kind: 'open'; level: Level; pack: LevelPack } {
  const enabled = useCurriculumFlag();
  const level = LEVELS.find((l) => l === param);
  const progressReady = useProgress((s) => s.ready);
  const levelsPassed = useProgress((s) => s.progress.levelsPassed);
  const loaded = useLevelPacks((s) => s.loaded);
  const status = useLevelPacks((s) => (level ? s.status[level] : undefined));
  const pack = useLevelPacks((s) => (level ? s.packs[level] : undefined));
  if (!enabled || !level) return { kind: 'leave' };
  if (!progressReady) return { kind: 'wait' };
  if (levelView({ levelsPassed }, level) === 'locked') return { kind: 'leave' };
  if (status === 'ready' && pack) return { kind: 'open', level, pack };
  if (!loaded) return { kind: 'wait' };
  return { kind: 'leave' };
}
