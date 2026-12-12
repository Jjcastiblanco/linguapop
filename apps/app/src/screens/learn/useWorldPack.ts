import { LEVELS, type Level, type LevelPack } from '@linguapop/content';
import { useCurriculumFlag, useLevelPacks } from '../../composition/context';

/**
 * El paquete del nivel de la ruta `/mundo/:level`, si se puede abrir: interruptor encendido y nivel
 * listo en el dispositivo. `wait` mientras aún no se lee lo guardado (al recargar en un mundo);
 * `leave` si no se puede abrir (se vuelve al mapa).
 */
export function useWorldPack(
  param: string | undefined,
): { kind: 'leave' } | { kind: 'wait' } | { kind: 'open'; level: Level; pack: LevelPack } {
  const enabled = useCurriculumFlag();
  const level = LEVELS.find((l) => l === param);
  const loaded = useLevelPacks((s) => s.loaded);
  const status = useLevelPacks((s) => (level ? s.status[level] : undefined));
  const pack = useLevelPacks((s) => (level ? s.packs[level] : undefined));
  if (!enabled || !level) return { kind: 'leave' };
  if (status === 'ready' && pack) return { kind: 'open', level, pack };
  if (!loaded) return { kind: 'wait' };
  return { kind: 'leave' };
}
