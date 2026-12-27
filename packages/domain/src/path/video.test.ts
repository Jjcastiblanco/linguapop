import { buildTestLevelPacks, videoExercises } from '@linguapop/content';
import { describe, expect, it } from 'vitest';
import { conVideo } from '../../../content/src/video.fixture';
import { buildDailyReviewList, buildReviewList } from '../practice';
import { foldEvents } from '../progress/fold';
import { skillReport, toReinforce } from '../progress/skill-progress';
import { TEST_CONTEXT as ctx, evento } from '../progress/test-support';
import { learningPath } from './learning-path';

const A1 = buildTestLevelPacks()[0]!;
const { pack, video } = conVideo(A1);
const UNIDAD = pack.units[0]!;
const IDS = videoExercises(video).map((e) => e.id);

const resp = (exerciseId: string, correct: boolean) =>
  evento(
    'exercise_answered@1',
    { exerciseId, correct, mode: 'practice' },
    '2026-10-27T10:00:00.000Z',
  );
const con = (...eventos: ReturnType<typeof resp>[]) => foldEvents(eventos, ctx);
const repaso = (progress: ReturnType<typeof con>) => ({
  units: [],
  progress,
  random: { next: () => 0 },
  levelUnits: [pack.units],
});

describe('videos en el camino', () => {
  const enCamino = (hechas: number, reviews = {}) =>
    learningPath(pack.units, {
      lessonsDone: { [UNIDAD.id]: hechas },
      chestsOpened: [],
      reviews,
    })[0]!;

  it('está abierto desde el principio y dice si ya se hizo la lección que lo prepara', () => {
    expect(enCamino(0).videos).toMatchObject([{ status: 'open', prepared: false }]);
    expect(enCamino(2).videos).toMatchObject([{ status: 'open', prepared: true }]);
  });

  it('queda hecho al responder todas sus preguntas, y sin él la unidad se completa igual', () => {
    expect(enCamino(2, { [IDS[0]!]: {} }).videos[0]!.status).toBe('open');
    expect(enCamino(2, { [IDS[0]!]: {}, [IDS[1]!]: {} }).videos[0]!.status).toBe('done');
    const todas = enCamino(UNIDAD.lessons.length);
    expect(todas).toMatchObject({ complete: true, chest: 'ready' });
  });
});

describe('preguntas de videos', () => {
  it('un fallo no gasta vidas ni da XP, y vuelve al repaso con su frase', () => {
    const antes = con();
    const s = con(resp(IDS[0]!, false));
    expect(s.hearts).toBe(antes.hearts);
    expect(s.xpByDay).toEqual(antes.xpByDay);
    expect(buildReviewList(repaso(s)).map((e) => e.id)).toEqual([IDS[0]]);
    const [e] = buildDailyReviewList(repaso(s), '2099-01-01');
    expect(e).toMatchObject({ id: IDS[0], heard: { text: video.questions[0]!.heard.en } });
    expect(toReinforce(pack.units, s, 'listen').map((i) => i.exercise.id)).toEqual([IDS[0]]);
  });

  it('cuentan en la escucha solo una vez respondidas: un video retirado no frena la barra', () => {
    const base = skillReport(A1.units, con()).listen.total;
    expect(skillReport(pack.units, con()).listen.total).toBe(base);
    expect(skillReport(pack.units, con(resp(IDS[0]!, true))).listen).toMatchObject({
      total: base + 1,
      learned: 1,
    });
    expect(skillReport(pack.units, con(resp(IDS[0]!, false))).listen).toMatchObject({
      total: base + 1,
      learned: 0,
    });
  });
});
