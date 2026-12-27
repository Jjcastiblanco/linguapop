import { buildTestLevelPacks, clipExercises, seedCourse, type Level } from '@linguapop/content';
import { describe, expect, it } from 'vitest';
import { CHEST_XP, isNovaUnlocked, learningPath, novaInLevels, rollChestReward } from './index';

const units = seedCourse.units;
const camino = (lessonsDone: Record<string, number> = {}, chestsOpened: string[] = []) =>
  learningPath(units, { lessonsDone, chestsOpened });
const estados = (u: ReturnType<typeof camino>[number]) => u.lessons.map((l) => l.status);

describe('camino de aprendizaje', () => {
  it('con el progreso vacío solo la primera lección está por hacer', () => {
    const c = camino();
    expect(c).toHaveLength(5);
    expect(estados(c[0]!)).toEqual(['current', 'locked', 'locked']);
    expect(c[0]).toMatchObject({ unlocked: true, complete: false, chest: 'locked' });
    for (const u of c.slice(1)) {
      expect(u).toMatchObject({ unlocked: false, complete: false, chest: 'locked' });
      expect(estados(u)).toEqual(['locked', 'locked', 'locked']);
    }
  });

  it('cada lección hecha deja la siguiente por hacer', () => {
    expect(estados(camino({ 'u-saludos': 1 })[0]!)).toEqual(['done', 'current', 'locked']);
    expect(estados(camino({ 'u-saludos': 2 })[0]!)).toEqual(['done', 'done', 'current']);
  });

  it('al completar una unidad se abre la siguiente y su cofre queda listo', () => {
    const c = camino({ 'u-saludos': 3 });
    expect(estados(c[0]!)).toEqual(['done', 'done', 'done']);
    expect(c[0]).toMatchObject({ complete: true, chest: 'ready' });
    expect(c[1]).toMatchObject({ unlocked: true, complete: false });
    expect(estados(c[1]!)).toEqual(['current', 'locked', 'locked']);
    expect(c[2]!.unlocked).toBe(false);
  });

  it('un clip se abre al completar su lección anterior y no cambia el estado de ninguna lección', () => {
    const conClips = buildTestLevelPacks()[0]!.units;
    const sinClips = conClips.map(({ clips: _clips, ...u }) => u);
    const estadoDe = (hechas: Record<string, number>, open = false) => {
      const progreso = { lessonsDone: hechas, chestsOpened: [] };
      const c = learningPath(conClips, progreso, { open });
      expect(c.map(estados)).toEqual(learningPath(sinClips, progreso, { open }).map(estados));
      return c.flatMap((u) => u.clips.map((x) => x.status));
    };
    expect(estadoDe({})).toEqual(['locked', 'locked']);
    expect(estadoDe({ 'u-saludos': 1 })).toEqual(['locked', 'locked']);
    expect(estadoDe({ 'u-saludos': 2 })).toEqual(['open', 'locked']);
    expect(estadoDe({ 'u-saludos': 3, 'u-comida': 2 })).toEqual(['open', 'open']);
    expect(estadoDe({}, true)).toEqual(['open', 'open']);
  });

  it('un clip queda hecho al responder todas sus preguntas, si está abierto', () => {
    const conClips = buildTestLevelPacks()[0]!.units;
    const ids = clipExercises(conClips[0]!.clips![0]!).map((e) => e.id);
    const estado = (respondidas: string[], hechas = 2) =>
      learningPath(conClips, {
        lessonsDone: { 'u-saludos': hechas },
        chestsOpened: [],
        reviews: Object.fromEntries(respondidas.map((id) => [id, {}])),
      })[0]!.clips[0]!.status;
    expect(estado([])).toBe('open');
    expect(estado(ids.slice(1))).toBe('open');
    expect(estado(ids)).toBe('done');
    expect(estado(ids, 1)).toBe('locked');
    const sinPreguntas = buildTestLevelPacks()[0]!.units;
    delete sinPreguntas[0]!.clips![0]!.questions;
    expect(
      learningPath(sinPreguntas, {
        lessonsDone: { 'u-saludos': 2 },
        chestsOpened: [],
        reviews: {},
      })[0]!.clips[0]!.status,
    ).toBe('open');
  });

  it('con `open` todo lo cerrado queda abierto; hechas, actual y cofres siguen la regla normal', () => {
    const c = learningPath(
      units,
      { lessonsDone: { 'u-saludos': 3, 'u-comida': 1 }, chestsOpened: [] },
      { open: true },
    );
    expect(estados(c[0]!)).toEqual(['done', 'done', 'done']);
    expect(estados(c[1]!)).toEqual(['done', 'current', 'open']);
    expect(estados(c[2]!)).toEqual(['open', 'open', 'open']);
    expect(c.every((u) => u.unlocked)).toBe(true);
    expect(c[0]!.chest).toBe('ready');
    expect(c[2]!.chest).toBe('locked');
    const actuales = c.flatMap((u) => u.lessons).filter((l) => l.status === 'current');
    expect(actuales).toHaveLength(1);
  });

  it('sin `open` el camino es el de siempre', () => {
    expect(learningPath(units, { lessonsDone: {}, chestsOpened: [] }, { open: false })).toEqual(
      camino(),
    );
  });

  it('el cofre abierto queda abierto y el de una unidad sin completar sigue cerrado', () => {
    const c = camino({ 'u-saludos': 3, 'u-comida': 1 }, ['u-saludos']);
    expect(c[0]!.chest).toBe('opened');
    expect(c[1]!.chest).toBe('locked');
  });

  it('una unidad completada sin haberse abierto (prueba de nivel) las deja todas hechas', () => {
    const c = camino({ 'u-saludos': 3, 'u-comida': 3, 'u-familia': 3 });
    expect(c.map((u) => u.complete)).toEqual([true, true, true, false, false]);
    expect(c.map((u) => u.chest)).toEqual(['ready', 'ready', 'ready', 'locked', 'locked']);
    expect(c[3]!.unlocked).toBe(true);
  });

  it('un contador mayor al de lecciones se trata como unidad completa', () => {
    expect(estados(camino({ 'u-saludos': 9 })[0]!)).toEqual(['done', 'done', 'done']);
  });

  it('una unidad cerrada no abre sus lecciones aunque el contador diga lo contrario', () => {
    const c = camino({ 'u-viajes': 2 });
    expect(c[3]!.unlocked).toBe(false);
    expect(estados(c[3]!)).toEqual(['locked', 'locked', 'locked']);
  });

  it('con todo hecho todas las unidades están completas', () => {
    const todo = Object.fromEntries(units.map((u) => [u.id, 3]));
    expect(camino(todo).every((u) => u.complete && u.chest === 'ready')).toBe(true);
  });
});

describe('Nova', () => {
  it('se desbloquea al terminar la primera unidad', () => {
    expect(isNovaUnlocked(units, {})).toBe(false);
    expect(isNovaUnlocked(units, { 'u-saludos': 2 })).toBe(false);
    expect(isNovaUnlocked(units, { 'u-saludos': 3 })).toBe(true);
    expect(isNovaUnlocked([], {})).toBe(false);
  });

  describe('con el currículo nuevo', () => {
    const [A1, A2] = buildTestLevelPacks();
    const packs = { A1: A1!, A2: A2! };
    const unidades = (
      lessonsDone: Record<string, number>,
      levelsPassed: Level[] = [],
      de: Parameters<typeof novaInLevels>[0] = packs,
    ) => {
      const { open, topics } = novaInLevels(de, { lessonsDone, levelsPassed });
      return { open, unidades: [...new Set(topics.map((d) => d.unitId))].sort() };
    };

    it('cerrada sin la primera unidad ni un nivel aprobado', () => {
      expect(unidades({ 'u-saludos': 2 })).toEqual({ open: false, unidades: [] });
    });

    it('con la primera unidad, los temas de las unidades abiertas de A1', () => {
      expect(unidades({ 'u-saludos': 3 })).toEqual({
        open: true,
        unidades: ['u-comida', 'u-saludos'],
      });
    });

    it('con A1 aprobado sin lecciones, todos los de A1 y los de la primera unidad de A2', () => {
      expect(unidades({}, ['A1'])).toEqual({
        open: true,
        unidades: ['u-comida', 'u-familia', 'u-saludos', 'u-viajes'],
      });
    });

    it('con C2 aprobado, todos; con un paquete sin bajar, los que haya', () => {
      expect(unidades({}, ['C2']).unidades).toHaveLength(5);
      expect(unidades({}, ['A1'], { A2: A2! })).toEqual({ open: true, unidades: ['u-viajes'] });
      expect(unidades({}, ['A1'], {})).toEqual({ open: true, unidades: [] });
    });
  });
});

describe('cofre', () => {
  it('da de 30 a 60 gemas y 20 de XP según el azar', () => {
    expect(rollChestReward({ next: () => 0 })).toEqual({ gems: 30, xp: CHEST_XP });
    expect(rollChestReward({ next: () => 0.5 })).toEqual({ gems: 45, xp: 20 });
    expect(rollChestReward({ next: () => 0.999999 })).toEqual({ gems: 60, xp: 20 });
  });

  it('con cualquier azar las gemas quedan dentro del rango', () => {
    for (let i = 0; i < 100; i++) {
      const g = rollChestReward({ next: () => i / 100 }).gems;
      expect(g).toBeGreaterThanOrEqual(30);
      expect(g).toBeLessThanOrEqual(60);
    }
  });
});
