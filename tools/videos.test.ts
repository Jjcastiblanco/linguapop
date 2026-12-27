import { describe, expect, it, vi } from 'vitest';
import { buildTestLevelPacks } from '../packages/content/src';
import { conVideo } from '../packages/content/src/video.fixture';
// @ts-expect-error módulos .mjs de herramienta, sin tipos
import {
  crearConsulta,
  leerLista,
  nivelDe,
  problemasDeVideos,
  segundosDe,
  vocabularioDe,
} from '../scripts/lib/videos.mjs';

const { pack, video } = conVideo(buildTestLevelPacks()[0]!);
const BIEN = { segundos: 100, incrustable: true, publico: true, paraNinos: false };
const mensajes = async (consultar?: unknown) =>
  (await problemasDeVideos(pack, consultar)).map((p: { message: string }) => p.message);
const responde = (ficha?: object) => async () =>
  new Map(ficha ? [[video.youtubeId, { ...BIEN, ...ficha }]] : []);

describe('comprobar los videos antes de publicar', () => {
  it('uno que YouTube permite pasa; un paquete sin videos no pregunta nada', async () => {
    expect(await mensajes(responde({}))).toEqual([]);
    const sinVideos = { ...pack, units: pack.units.map((u) => ({ ...u, videos: undefined })) };
    expect(await problemasDeVideos(sinVideos, undefined)).toEqual([]);
  });

  it.each([
    ['infantil', { paraNinos: true }, /Hecho para niños/],
    ['no incrustable', { incrustable: false }, /no deja mostrarlo/],
    ['privado', { publico: false }, /privado/],
    ['más corto que su tramo', { segundos: 60 }, /termina en 95/],
  ])('uno %s no pasa', async (_, ficha, mensaje) => {
    expect((await mensajes(responde(ficha))).join()).toMatch(mensaje);
  });

  it('uno que no existe, o sin clave para preguntar, tampoco', async () => {
    expect(await mensajes(responde())).toEqual(['no existe en YouTube']);
    expect(await mensajes()).toEqual([expect.stringMatching(/falta YOUTUBE_API_KEY/)]);
  });

  it('la clave va en la cabecera y sin el dato de niños se toma como infantil', async () => {
    const fetchFn = vi.fn(async () =>
      Response.json({
        items: [
          {
            id: video.youtubeId,
            contentDetails: { duration: 'PT1M40S' },
            status: { embeddable: true, privacyStatus: 'public' },
          },
        ],
      }),
    );
    const fichas = await crearConsulta('secreta', fetchFn)([video.youtubeId]);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).not.toContain('secreta');
    expect(init.headers).toEqual({ 'X-goog-api-key': 'secreta' });
    expect(fichas.get(video.youtubeId)).toMatchObject({ segundos: 100, paraNinos: true });
    expect(crearConsulta(undefined)).toBeUndefined();
  });

  it('lee las duraciones de YouTube', () => {
    expect(['PT1M35S', 'PT45S', 'PT1H', 'P0D', undefined].map(segundosDe)).toEqual([
      95, 45, 3600, 0, 0,
    ]);
  });
});

describe('vocabulario de una transcripción', () => {
  const leccion = (...frases: string[]) => ({ teach: frases.map((en) => ({ en, es: 'x' })) });

  it('separa contracciones y cuenta lo enseñado', () => {
    const v = vocabularioDe('I’m Mark. I do not know.', [leccion('I am', "I don't know")]);
    expect(v).toMatchObject({ total: 7, porcentaje: 85, nuevas: [['mark', 1]] });
  });

  it('un phrasal verb es una pieza nueva aunque se conozcan sus palabras, también separado', () => {
    const lecciones = [leccion('get', 'up', 'turn', 'the light', 'off', 'I')];
    const v = vocabularioDe('I got up. Turn the light off.', lecciones);
    expect(v.phrasalVerbs).toEqual([
      ['get up', 1],
      ['turn off', 1],
    ]);
    const enseñado = vocabularioDe('I get up.', [...lecciones, leccion('get up')]);
    expect(enseñado).toMatchObject({ porcentaje: 100, phrasalVerbs: [] });
  });

  it('una partícula de la frase siguiente no lo forma', () => {
    expect(vocabularioDe('Turn left. Off we go.', []).phrasalVerbs).toEqual([]);
  });

  it('no cuenta los nombres indicados ni las letras deletreadas', () => {
    const v = vocabularioDe('Anna’s new. Is that A-N-N-A?', [leccion('is', 'new')], ['Anna']);
    expect(v).toMatchObject({ total: 4, porcentaje: 75, nuevas: [['that', 1]] });
  });
});

describe('palabras del nivel', () => {
  const lista = leerLista(
    '\uFEFFheadword,pos,CEFR\r\na.m./am,adverb,B1\r\nbe,verb,A1\r\ncome,verb,A1\r\nover,adverb,A1\r\nstore,verb,B2\r\nstore/shop,noun,A2\r\nexit,noun,B1\r\n',
  );

  it('toma el nivel más bajo de cada palabra y todas sus variantes', () => {
    expect(['store', 'shop', 'exit'].map((p) => lista.get(p))).toEqual(['A2', 'A2', 'B1']);
  });

  it('una lista sin sus columnas se rechaza', () => {
    expect(() => leerLista('palabra,nivel\nhello,A1')).toThrow(/headword/);
  });

  it('cuenta las del nivel y anteriores en cualquier forma, y dice cuáles sobran', () => {
    const v = nivelDe('Anna is coming. Shops! Exit. Metro.', lista, 'A2', ['Anna']);
    expect(v).toEqual({
      total: 5,
      porcentaje: 60,
      fuera: [
        ['exit [B1]', 1],
        ['metro [sin nivel]', 1],
      ],
    });
    expect(nivelDe('Shops', lista, 'A1').porcentaje).toBe(0);
  });

  it('un phrasal verb no pasa por sabido palabra por palabra', () => {
    expect(nivelDe('Come over. Come.', lista, 'A1')).toMatchObject({ total: 1, porcentaje: 100 });
  });
});
