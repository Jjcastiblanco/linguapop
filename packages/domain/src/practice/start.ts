import type { Course, ExerciseSkill } from '@linguapop/content';
import type { SessionMode } from '../events';
import type { LessonConfig } from '../lesson';
import { currentHearts, type ProgressState, type Skill } from '../progress';
import type { ExamScores } from '../ports';
import type { DayKey } from '../streak';
import {
  TIMED_SECONDS,
  buildDailyReviewList,
  buildExamReinforceList,
  buildPersonalizedList,
  buildPlacementList,
  buildLevelReinforceList,
  buildReinforceList,
  buildReviewList,
  buildStreakRepairList,
  buildTimedList,
  type PracticeInput,
} from './lists';
import { isUnitComplete } from './unlock';

export type PracticeKind =
  | { kind: 'review' }
  | { kind: 'daily' }
  | { kind: 'reinforce'; skill?: Skill }
  /** Refuerzo de una habilidad en un nivel (currículo nuevo): `units` son las del paquete del nivel. */
  | { kind: 'reinforce-level'; units: Course['units']; skill: ExerciseSkill }
  /** Refuerzos tras reprobar el examen de un nivel, según sus notas; `speak`: hay micrófono para el habla. */
  | { kind: 'reinforce-exam'; units: Course['units']; scores: ExamScores; speak: boolean }
  | { kind: 'personalized' }
  | { kind: 'timed' }
  | { kind: 'placement'; unitId: string }
  /** Repaso extra para reparar la racha rota: lo vencido o, si no hay, de lecciones hechas. */
  | { kind: 'streak-repair' };

export type PracticeFailure =
  'pro-required' | 'nothing-to-review' | 'unit-not-found' | 'unit-completed' | 'no-hearts';

export type PracticeResult =
  { ok: true; config: LessonConfig } | { ok: false; reason: PracticeFailure };

const MODE: Record<PracticeKind['kind'], SessionMode> = {
  review: 'review',
  daily: 'review',
  reinforce: 'review',
  'reinforce-level': 'review',
  'reinforce-exam': 'review',
  personalized: 'practice',
  timed: 'timed',
  placement: 'test',
  'streak-repair': 'review',
};

/**
 * Prepara la configuración de una sesión de práctica. Todos son del plan PRO salvo el repaso de hoy (`daily`), los refuerzos (`reinforce`, `reinforce-level`, `reinforce-exam`) y el repaso extra de la racha (`streak-repair`), que son para todos.
 * `today` sirve para saber las vidas del día en el plan gratis.
 */
export function practiceConfig(
  request: PracticeKind,
  input: PracticeInput & { progress: ProgressState },
  today: DayKey,
): PracticeResult {
  const { progress } = input;
  const free = [
    'daily',
    'reinforce',
    'reinforce-level',
    'reinforce-exam',
    'streak-repair',
  ].includes(request.kind);
  if (!free && progress.settings.plan !== 'pro') return { ok: false, reason: 'pro-required' };
  const base = {
    mode: MODE[request.kind],
    plan: progress.settings.plan,
    hearts: currentHearts(progress, today),
  };

  switch (request.kind) {
    case 'review': {
      const exercises = buildReviewList(input);
      return exercises.length === 0
        ? { ok: false, reason: 'nothing-to-review' }
        : { ok: true, config: { ...base, exercises } };
    }
    case 'daily': {
      const exercises = buildDailyReviewList(input, today);
      return exercises.length === 0
        ? { ok: false, reason: 'nothing-to-review' }
        : { ok: true, config: { ...base, exercises } };
    }
    case 'reinforce': {
      const exercises = buildReinforceList(
        input,
        request.skill ? 'skill' : 'retention',
        request.skill,
      );
      return exercises.length === 0
        ? { ok: false, reason: 'nothing-to-review' }
        : { ok: true, config: { ...base, exercises } };
    }
    case 'reinforce-level': {
      const exercises = buildLevelReinforceList(request.units, progress, request.skill);
      return exercises.length === 0
        ? { ok: false, reason: 'nothing-to-review' }
        : { ok: true, config: { ...base, exercises } };
    }
    case 'reinforce-exam': {
      const { units, scores, speak } = request;
      const exercises = buildExamReinforceList(units, progress, scores, speak);
      return exercises.length === 0
        ? { ok: false, reason: 'nothing-to-review' }
        : { ok: true, config: { ...base, exercises } };
    }
    case 'streak-repair': {
      const due = buildDailyReviewList(input, today);
      const exercises = due.length > 0 ? due : buildStreakRepairList(input);
      return exercises.length === 0
        ? { ok: false, reason: 'nothing-to-review' }
        : { ok: true, config: { ...base, exercises, streakRepair: true } };
    }
    case 'personalized':
      return { ok: true, config: { ...base, exercises: buildPersonalizedList(input) } };
    case 'timed':
      return {
        ok: true,
        config: { ...base, exercises: buildTimedList(input), timeLimitSec: TIMED_SECONDS },
      };
    case 'placement': {
      const unit = input.units.find((u) => u.id === request.unitId);
      if (!unit) return { ok: false, reason: 'unit-not-found' };
      if (isUnitComplete(unit, progress.lessonsDone))
        return { ok: false, reason: 'unit-completed' };
      return {
        ok: true,
        config: { ...base, exercises: buildPlacementList(input, unit.id), unitId: unit.id },
      };
    }
  }
}
