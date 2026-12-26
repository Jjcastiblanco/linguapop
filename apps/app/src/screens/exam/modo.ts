import { LEVELS, type Level } from '@linguapop/content';
import {
  currentLevel,
  type ExamAppeal,
  type ExamMode,
  type ExamSkill,
  type ExamStatus,
  type ProgressState,
} from '@linguapop/domain';
import { t, type TextKey } from '../../i18n';

/** Textos del examen que en el simulacro dicen otra cosa; los demás sirven a los dos. */
const MOCK_TEXT: Partial<Record<TextKey, TextKey>> = {
  'exam.exit': 'mock.exit',
  'exam.grading': 'mock.grading',
  'exam.submitError': 'mock.submitError',
  'exam.gate.error': 'mock.error',
  'exam.gate.grading': 'mock.gate.grading',
  'exam.gate.annulled': 'mock.annulled',
  'exam.quota': 'mock.quota',
  'exam.rules.title': 'mock.rules.title',
  'exam.rules.once': 'mock.rules.once',
  'exam.rules.what': 'mock.rules.what',
  'exam.mic.notSpent': 'mock.mic.notSpent',
  'exam.lost.back': 'mock.lost.back',
  'exam.passed.score': 'mock.passed.score',
};

/** Un texto del examen según el modo. */
export const tm = (mode: ExamMode, key: TextKey, params?: Parameters<typeof t>[1]) =>
  t(mode === 'simulacro' ? (MOCK_TEXT[key] ?? key) : key, params);

/** La pantalla del intento de un modo. */
export const examPath = (mode: ExamMode, level: Level) => `/mundo/${level}/${mode}`;

/** «Preparación» de un nivel: barras, refuerzos, simulacro y acceso al examen. */
export const prepPath = (level: Level) => `/mundo/${level}/preparacion`;

/** ¿Es la ruta de la preparación de algún nivel? */
export const isPrepPath = (path: unknown): path is string =>
  LEVELS.some((level) => prepPath(level) === path);

/** Nombre de una habilidad del examen. */
export const skillName = (skill: string) => t(`exam.skill.${skill}` as TextKey);

/** Escritura y habla son tareas; lectura y escucha, preguntas. */
export const isTaskSkill = (skill: ExamSkill) => skill === 'write' || skill === 'speak';

/** Simulacros que le quedan hoy; `null` si el servidor no lo dice. */
export const mocksLeft = ({ mocks }: ExamStatus) =>
  mocks ? Math.max(0, mocks.limit - mocks.used) : null;

/**
 * ¿El simulacro aprobado de hoy no vale porque el progreso se reinició después de empezarlo? `mocks.passed` es de TU
 * NIVEL: el de un nivel ya superado no se confunde con uno perdido.
 */
export function mockVoided({ result, mocks, level }: ExamStatus): boolean {
  if (!result?.passed || !mocks) return false;
  const ahead = LEVELS.indexOf(result.level) - LEVELS.indexOf(level);
  return ahead === 0 ? !mocks.passed : ahead > 0;
}

/**
 * ¿Va el servidor por delante del progreso de la app? Pasa cuando `estado` aplica una apelación: hay que sincronizar para
 * bajar el nivel o la nota corregida.
 */
export function serverAhead(status: ExamStatus, progress: ProgressState): boolean {
  if (LEVELS.indexOf(status.level) > LEVELS.indexOf(currentLevel(progress))) return true;
  return (status.appeals ?? []).some(
    (a) => a.outcome !== null && a.revision > (progress.examAttempts[a.attemptId]?.revision ?? 0),
  );
}

/** En qué quedó una apelación reprobada: la nota cambió en alguna habilidad, o es la misma. */
export function appealTitle({ previous, scores }: NonNullable<ExamAppeal['outcome']>): TextKey {
  const same = (['read', 'write', 'listen', 'speak', 'total'] as const).every(
    (k) => previous[k] === scores[k],
  );
  return same ? 'appeal.kept' : 'appeal.changed';
}
