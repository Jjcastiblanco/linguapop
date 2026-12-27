import { describe, expect, it } from 'vitest';
import { checkAnswer } from '../exercises';
import { buildDailyReviewList, buildReviewList, dailyReviewCount } from '../practice';
import { MAX_SUMMARY_MISTAKES, foldEvents, initialProgress } from '../progress';
import { TEST_CONTEXT, evento } from '../progress/test-support';
import { fixesMistake, summaryExerciseId } from './summary';

const falla = (wrong = 'have went', correct = 'went', dia = '2026-10-27') =>
  evento(
    'summary_mistake@1',
    {
      exerciseId: summaryExerciseId('c-vecino', wrong, correct),
      clipId: 'c-vecino',
      wrong,
      correct,
    },
    `${dia}T12:00:00.000Z`,
  );
const ID = falla().payload.exerciseId;
const entrada = (progress: ReturnType<typeof initialProgress>) => ({
  units: [],
  progress,
  random: { next: () => 0 },
});

describe('el intento de corregir', () => {
  it('no mira mayúsculas, puntuación, contracciones ni ortografía británica', () => {
    expect(fixesMistake(' She Has gone. ', 'she has gone')).toBe(true);
    expect(fixesMistake("I'm happy", 'I am happy')).toBe(true);
    expect(fixesMistake('my favourite', 'my favorite')).toBe(true);
  });
  it('no tolera erratas: el error puede ser una letra', () => {
    expect(fixesMistake('contry', 'country')).toBe(false);
    expect(fixesMistake('have went', 'went')).toBe(false);
  });
});

describe('errores de resúmenes en el progreso', () => {
  it('queda pendiente y vence mañana, sin tocar XP, vidas, racha ni aciertos', () => {
    const s = foldEvents([evento('settings_changed@1', { plan: 'free' }), falla()], TEST_CONTEXT);
    const antes = foldEvents([evento('settings_changed@1', { plan: 'free' })], TEST_CONTEXT);
    expect(s.summaryMistakes).toEqual({ [ID]: { wrong: 'have went', correct: 'went' } });
    expect(s.errors).toEqual([ID]);
    expect(s.reviews[ID]).toEqual({ stage: 0, due: '2026-10-28' });
    expect({ xp: s.xp, hearts: s.hearts, streak: s.streak, stats: s.stats }).toEqual({
      xp: antes.xp,
      hearts: antes.hearts,
      streak: antes.streak,
      stats: antes.stats,
    });
  });

  it('el mismo error revisado dos veces cuenta una', () => {
    const s = foldEvents([falla(), falla('Have went', 'went.', '2026-10-29')], TEST_CONTEXT);
    expect(Object.keys(s.summaryMistakes)).toEqual([ID]);
    expect(s.weak[ID]).toBe(1);
    expect(s.reviews[ID]?.due).toBe('2026-10-28');
  });

  it('en el repaso se escribe bien el trozo; acertar lo quita y fallar no gasta vidas', () => {
    const s = foldEvents([falla()], TEST_CONTEXT);
    expect(dailyReviewCount(entrada(s), '2026-10-27')).toBe(0);
    const [e] = buildDailyReviewList(entrada(s), '2026-10-28');
    expect(e).toMatchObject({ id: ID, type: 'write', fix: 'have went', en: 'went' });
    expect(buildReviewList(entrada(s))).toEqual([e]);
    expect(checkAnswer(e!, { type: 'write', text: 'Went' }).ok).toBe(true);
    expect(checkAnswer(e!, { type: 'write', text: 'wemt' }).ok).toBe(false);
    const responde = (correct: boolean) =>
      foldEvents(
        [
          evento('settings_changed@1', { plan: 'free' }),
          falla(),
          evento(
            'exercise_answered@1',
            { exerciseId: ID, correct, mode: 'review' },
            '2026-10-28T12:00:00.000Z',
          ),
        ],
        TEST_CONTEXT,
      );
    expect(responde(true).errors).toEqual([]);
    expect(responde(true).reviews[ID]?.stage).toBe(1);
    expect(responde(false).hearts).toBe(5);
  });

  it('una errata de una letra en el repaso no se tolera, porque sería el mismo error', () => {
    const e = buildReviewList(entrada(foldEvents([falla('contry', 'country')], TEST_CONTEXT)))[0]!;
    expect(checkAnswer(e, { type: 'write', text: 'contry' }).ok).toBe(false);
  });

  it('se guardan los últimos; el más viejo sale con todo lo suyo', () => {
    const eventos = Array.from({ length: MAX_SUMMARY_MISTAKES + 1 }, (_, i) =>
      evento(
        'summary_mistake@1',
        { exerciseId: `sum-c-n${i}`, clipId: 'c', wrong: `mal ${i}`, correct: `bien ${i}` },
        new Date(Date.UTC(2026, 9, 1, 0, i)).toISOString(),
      ),
    );
    const s = foldEvents(eventos, TEST_CONTEXT);
    expect(Object.keys(s.summaryMistakes)).toHaveLength(MAX_SUMMARY_MISTAKES);
    for (const lugar of [s.summaryMistakes, s.reviews, s.weak]) {
      expect(lugar).not.toHaveProperty('sum-c-n0');
    }
    expect(s.errors).not.toContain('sum-c-n0');
  });
});
