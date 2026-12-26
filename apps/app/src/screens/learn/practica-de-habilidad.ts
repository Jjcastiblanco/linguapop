import type { ExerciseSkill, Unit } from '@linguapop/content';
import { dayKey, practiceConfig, type ExamScores, type PracticeKind } from '@linguapop/domain';
import { useNavigate } from 'react-router';
import { useProgress, useServices } from '../../composition/context';
import { PRACTICE_SESSION_PATH } from '../practice/PracticeScreen';

/** Práctica dirigida de una habilidad de un nivel (refuerzo): la abren las barras del mundo y el resultado del examen. */
export type SkillPractice = {
  /** Habla necesita micrófono con reconocimiento de voz; las demás habilidades siempre se pueden practicar. */
  canPractice: (skill: ExerciseSkill) => boolean;
  /** Arma la práctica `reinforce-level` de esa habilidad y la abre; `false` si no se pudo (sin micrófono o sin nada). */
  practice: (skill: ExerciseSkill) => boolean;
  /** Abre los refuerzos tras reprobar (`reinforce-exam`): los mismos que lista `examReinforce`. */
  practiceExam: (scores: ExamScores) => boolean;
};

/**
 * Abre el refuerzo de una habilidad sobre las unidades de un nivel, con la regla del micrófono para habla. `exitTo`: a
 * dónde vuelve la práctica al salir (la preparación del examen); sin él, a Practicar.
 */
export function useSkillPractice(units: readonly Unit[], exitTo?: string): SkillPractice {
  const { composition, lesson } = useServices();
  const progress = useProgress((s) => s.progress);
  const navigate = useNavigate();

  const canPractice = (skill: ExerciseSkill) =>
    skill !== 'speak' || composition.speech.capabilities().canListen;

  const open = (request: PracticeKind) => {
    const today = dayKey(composition.clock.now(), progress.settings.timeZone);
    const result = practiceConfig(
      request,
      { units: composition.course.units, progress, random: composition.random },
      today,
    );
    if (!result.ok) return false;
    lesson.getState().start(result.config);
    navigate(PRACTICE_SESSION_PATH, exitTo ? { state: { exitTo } } : {});
    return true;
  };

  const practice = (skill: ExerciseSkill) =>
    canPractice(skill) && open({ kind: 'reinforce-level', units: [...units], skill });

  const practiceExam = (scores: ExamScores) =>
    open({ kind: 'reinforce-exam', units: [...units], scores, speak: canPractice('speak') });

  return { canPractice, practice, practiceExam };
}
