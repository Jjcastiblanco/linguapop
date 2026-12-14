import type { ExerciseSkill, Unit } from '@linguapop/content';
import { dayKey, practiceConfig } from '@linguapop/domain';
import { useNavigate } from 'react-router';
import { useProgress, useServices } from '../../composition/context';
import { PRACTICE_SESSION_PATH } from '../practice/PracticeScreen';

/** Práctica dirigida de una habilidad de un nivel (refuerzo): la abren las barras del mundo y el resultado del examen. */
export type SkillPractice = {
  /** Habla necesita micrófono con reconocimiento de voz; las demás habilidades siempre se pueden practicar. */
  canPractice: (skill: ExerciseSkill) => boolean;
  /** Arma la práctica `reinforce-level` de esa habilidad y la abre; `false` si no se pudo (sin micrófono o sin nada). */
  practice: (skill: ExerciseSkill) => boolean;
};

/** Abre el refuerzo de una habilidad sobre las unidades de un nivel, con la regla del micrófono para habla. */
export function useSkillPractice(units: readonly Unit[]): SkillPractice {
  const { composition, lesson } = useServices();
  const progress = useProgress((s) => s.progress);
  const navigate = useNavigate();

  const canPractice = (skill: ExerciseSkill) =>
    skill !== 'speak' || composition.speech.capabilities().canListen;

  const practice = (skill: ExerciseSkill) => {
    if (!canPractice(skill)) return false;
    const today = dayKey(composition.clock.now(), progress.settings.timeZone);
    const result = practiceConfig(
      { kind: 'reinforce-level', units: [...units], skill },
      { units: composition.course.units, progress, random: composition.random },
      today,
    );
    if (!result.ok) return false;
    lesson.getState().start(result.config);
    navigate(PRACTICE_SESSION_PATH);
    return true;
  };

  return { canPractice, practice };
}
