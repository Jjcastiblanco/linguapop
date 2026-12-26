import type { DialogueTopic } from '@linguapop/content';
import { currentUnitId, isNovaUnlocked, novaInLevels } from '@linguapop/domain';
import {
  useCurriculumFlag,
  useLevelPacks,
  useProgress,
  useServices,
} from '../../composition/context';

/** ¿Contesta Nova, y de qué temas se puede hablar? Con el currículo nuevo salen de los paquetes por nivel. */
export function useNova(): { open: boolean; topics: DialogueTopic[] } {
  const { units, dialogues } = useServices().composition.course;
  const progress = useProgress((s) => s.progress);
  const packs = useLevelPacks((s) => s.packs);
  const curriculum = useCurriculumFlag();

  const position = (id: string | undefined) => units.findIndex((u) => u.id === id);
  const upTo = Math.max(0, position(currentUnitId(units, progress.lessonsDone)));
  const today = {
    open: isNovaUnlocked(units, progress.lessonsDone),
    topics: dialogues.filter((d) => position(d.unitId) <= upTo),
  };
  if (!curriculum) return today;
  const { open, topics } = novaInLevels(packs, progress);
  // Sin paquetes en memoria (sin bajar aún) quedan los temas del curso que trae la app.
  return { open: open || today.open, topics: topics.length > 0 ? topics : today.topics };
}
