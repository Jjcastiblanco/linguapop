import { describe, expect, it } from 'vitest';
import { audioKey } from './audio';
import {
  LevelPackSchema,
  buildTestLevelPacks,
  neededClipAudio,
  neededPackAudio,
  validatePack,
} from './level-pack';
import { VIDEO_MAX_SECONDS, VideoSchema, videoExercises, type Video } from './video';
import { conVideo } from './video.fixture';

const A1 = buildTestLevelPacks()[0]!;
const problemas = (cambiar: (v: Video) => void) => {
  const { pack, video } = conVideo(A1);
  cambiar(video);
  const r = validatePack(pack);
  return r.ok ? [] : r.problems.map((p) => `${p.code}: ${p.message}`);
};

describe('videos en un paquete', () => {
  it('uno completo se puede publicar y se conserva al leerlo', () => {
    const { pack, video } = conVideo(A1);
    const r = validatePack(pack);
    expect(r.ok && r.pack.units[0]!.videos).toEqual([video]);
  });

  it('un paquete sin videos sigue siendo válido', () => {
    const { pack } = conVideo(A1);
    delete pack.units[0]!.videos;
    expect(validatePack(pack).ok).toBe(true);
  });

  it.each<[string, (v: Video) => void, RegExp]>([
    ['pasa del tope del nivel', (v) => (v.end = v.start + 121), /dura 121 s y en A1/],
    ['trae una sola pregunta', (v) => v.questions.pop(), /de 2 a 4 preguntas/],
    ['trae una sola frase', (v) => v.sounds.pop(), /de 2 a 3 frases/],
    ['no tiene la pregunta en inglés', (v) => delete v.questions[1]!.en, /pregunta 2 en inglés/],
    ['termina antes de empezar', (v) => (v.end = 2), /debe ir después/],
    ['cita un segundo fuera del tramo', (v) => (v.sounds[0]!.at = 99), /fuera del tramo/],
    ['va tras una lección ajena', (v) => (v.afterLessonId = 'otra'), /lección inexistente/],
    ['no lleva el id de su unidad', (v) => (v.id = 'otro-v1'), /debe empezar por/],
    ['trae un enlace en vez del id', (v) => (v.youtubeId = 'https://youtu.be/x'), /11 caracteres/],
    ['repite una opción', (v) => (v.questions[0]!.options = ['a', 'a']), /no pueden repetirse/],
  ])('no se publica si %s', (_, cambiar, mensaje) => {
    expect(problemas(cambiar).join('\n')).toMatch(mensaje);
  });

  it('los topes son cortos y suben con el nivel', () => {
    expect([VIDEO_MAX_SECONDS.A1, VIDEO_MAX_SECONDS.A2, VIDEO_MAX_SECONDS.B1]).toEqual([
      120, 180, 240,
    ]);
  });

  it('su audio viaja con el paquete en los dos acentos: preguntas normales, frases lentas', () => {
    const { pack, video } = conVideo(A1);
    const antes = neededClipAudio(A1);
    const us = [
      ...video.questions.map((q) => audioKey(q.heard.en, 'normal')),
      ...video.sounds.map((s) => audioKey(s.en, 'slow')),
    ];
    expect([...neededClipAudio(pack).keys()].filter((k) => !antes.has(k))).toEqual(us);
    const gb = neededPackAudio(pack, 'gb');
    expect(gb.has(audioKey(video.sounds[0]!.en, 'slow', 'bf_emma'))).toBe(true);
  });

  it('una app que no conoce los videos los ignora', () => {
    // Lo mismo que hace una app anterior con una clave que no conoce.
    const crudo = { ...conVideo(A1).pack.units[0]!, novedad: [1] };
    const leido = LevelPackSchema.parse({ ...A1, units: [crudo, ...A1.units.slice(1)] });
    expect(leido.units[0]).not.toHaveProperty('novedad');
  });
});

it('cada pregunta es un ejercicio de escucha con su frase y un id que no gasta vidas', () => {
  const { video } = conVideo(A1);
  const [primera] = videoExercises(VideoSchema.parse(video));
  expect(primera).toMatchObject({
    id: `clip-video-${video.id}-q1`,
    type: 'mc',
    skill: 'listen',
    heard: { text: 'They are at a coffee shop.', voice: 'af_heart', voiceGb: 'bf_emma' },
  });
});
