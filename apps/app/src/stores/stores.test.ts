import { describe, expect, it } from 'vitest';
import { createComposition } from '../composition';
import { createServices } from '../composition/context';
import { memoria, nuevoId, relojFalso } from '../test/helpers';
import type { PendingEvent } from '@linguapop/domain';

const leccion: PendingEvent = {
  type: 'session_completed@1',
  payload: {
    mode: 'lesson',
    unitId: 'u-saludos',
    lessonId: 'u-saludos-l1',
    correct: 10,
    wrong: 0,
    answered: 10,
    durationSec: 60,
    outOfHearts: false,
  },
};

async function arrancar(
  m = memoria(),
  opts: { timeZone?: string; clock?: ReturnType<typeof relojFalso> } = {},
) {
  const services = createServices(
    createComposition({
      storage: m.storage,
      timeZone: opts.timeZone ?? 'UTC',
      newId: nuevoId,
      ...(opts.clock ? { clock: opts.clock } : {}),
    }),
  );
  await Promise.all([services.ui.getState().load(), services.progress.getState().load()]);
  return services;
}

describe('almacén de progreso', () => {
  it('arranca vacío y listo, sin eventos si la zona horaria ya coincide', async () => {
    const { progress } = await arrancar();
    expect(progress.getState().ready).toBe(true);
    expect(progress.getState().events).toEqual([]);
    expect(progress.getState().progress.xp).toBe(0);
  });

  it('registra la zona horaria del dispositivo una sola vez, también tras recargar', async () => {
    const m = memoria();
    const a = await arrancar(m, { timeZone: 'America/Bogota' });
    expect(a.progress.getState().progress.settings.timeZone).toBe('America/Bogota');
    expect(a.progress.getState().events).toHaveLength(1);
    const b = await arrancar(m, { timeZone: 'America/Bogota' });
    expect(b.progress.getState().events).toHaveLength(1);
    expect(b.progress.getState().progress.settings.timeZone).toBe('America/Bogota');
  });

  it('guarda los eventos con id, instante y versión de contenido, y reconstruye el estado', async () => {
    const m = memoria();
    const reloj = relojFalso();
    const { progress } = await arrancar(m, { clock: reloj });
    await progress.getState().record([leccion]);
    const [evento] = progress.getState().events;
    expect(evento).toMatchObject({
      type: 'session_completed@1',
      contentVersion: 0,
      occurredAt: '2026-10-27T12:00:00.000Z',
    });
    expect(evento!.id).toMatch(/^[0-9a-f-]{36}$/);
    const p = progress.getState().progress;
    expect(p).toMatchObject({ xp: 120, gems: 90 });
    expect(p.lessonsDone['u-saludos']).toBe(1);
    expect(p.streak.streak).toBe(1);
  });

  it('conserva el progreso tras recargar la página', async () => {
    const m = memoria();
    const reloj = relojFalso();
    const a = await arrancar(m, { clock: reloj });
    await a.progress.getState().record([leccion]);
    const b = await arrancar(m, { clock: reloj });
    expect(b.progress.getState().progress).toEqual(a.progress.getState().progress);
    expect(b.progress.getState().progress.xp).toBe(120);
  });

  it('dos eventos en el mismo milisegundo se guardan y pliegan en el orden en que se registraron', async () => {
    const { progress } = await arrancar(memoria(), { clock: relojFalso() });
    await progress.getState().record([
      { type: 'settings_changed@1', payload: { plan: 'free' } },
      {
        type: 'exercise_answered@1',
        payload: { exerciseId: 'u-saludos-e01', correct: false, mode: 'lesson' },
      },
    ]);
    const ms = progress.getState().events.map((e) => Date.parse(e.occurredAt));
    expect(ms[1]! > ms[0]!).toBe(true);
    expect(progress.getState().progress.hearts).toBe(4); // el cambio a plan gratis se aplicó antes del fallo
  });

  it('borrar el progreso lo deja en cero y también tras recargar', async () => {
    const m = memoria();
    const a = await arrancar(m, { clock: relojFalso() });
    await a.progress.getState().record([leccion]);
    await a.progress.getState().reset();
    expect(a.progress.getState().progress.xp).toBe(0);
    const b = await arrancar(m, { clock: relojFalso() });
    expect(b.progress.getState().events).toEqual([]);
  });
});

describe('almacén de progreso: lecciones de un mundo', () => {
  const deMundo: PendingEvent = {
    type: 'session_completed@1',
    payload: { ...leccion.payload, level: 'A1', unitId: 'u-a1-hola', lessonId: 'u-a1-hola-l1' },
  } as PendingEvent;

  it('se repliegan con las unidades del paquete cuando llegan', async () => {
    const { progress } = await arrancar(memoria(), { clock: relojFalso() });
    await progress.getState().record([deMundo]);
    expect(progress.getState().progress.lessonsDone['u-a1-hola'] ?? 0).toBe(0);
    const units = { A1: [{ id: 'u-a1-hola', lessonIds: ['u-a1-hola-l1', 'u-a1-hola-l2'] }] };
    progress.getState().setLevelUnits(units);
    expect(progress.getState().progress.lessonsDone['u-a1-hola']).toBe(1);
    const antes = progress.getState().progress;
    progress.getState().setLevelUnits({ ...units });
    expect(progress.getState().progress).toBe(antes); // mismas unidades: no se repliega
  });
});

describe('almacén de preferencias', () => {
  it('empieza con tema automático, sonido y subtítulos activados', async () => {
    const { ui } = await arrancar();
    expect(ui.getState()).toMatchObject({
      theme: 'auto',
      sound: true,
      subtitles: true,
      accent: 'us',
    });
  });

  it('guarda cada cambio y lo recuerda al recargar', async () => {
    const m = memoria();
    const a = await arrancar(m);
    await a.ui.getState().setTheme('dark');
    await a.ui.getState().setSound(false);
    await a.ui.getState().setSubtitles(false);
    await a.ui.getState().setAccent('gb');
    const b = await arrancar(m);
    expect(b.ui.getState()).toMatchObject({
      theme: 'dark',
      sound: false,
      subtitles: false,
      accent: 'gb',
    });
  });

  it('las ofertas de prueba de nivel descartadas se guardan sin repetirse y sobreviven al reinicio', async () => {
    const m = memoria();
    const a = await arrancar(m);
    await a.ui.getState().dismissPlacement('u-comida');
    await a.ui.getState().dismissPlacement('u-comida');
    expect(a.ui.getState().placementDismissed).toEqual(['u-comida']);
    expect((await arrancar(m)).ui.getState().placementDismissed).toEqual(['u-comida']);
    m.data.set('linguapop:ui:v1', JSON.stringify({ placementDismissed: ['x', 3, null, 'x'] }));
    expect((await arrancar(m)).ui.getState().placementDismissed).toEqual(['x']);
  });

  it('ignora preferencias corruptas o inválidas', async () => {
    const m = memoria();
    m.data.set('linguapop:ui:v1', '{roto');
    expect((await arrancar(m)).ui.getState()).toMatchObject({ theme: 'auto', sound: true });
    m.data.set('linguapop:ui:v1', JSON.stringify({ theme: 'neón', sound: 'sí', subtitles: false }));
    expect((await arrancar(m)).ui.getState()).toMatchObject({
      theme: 'auto',
      sound: true,
      subtitles: false,
    });
  });
});

describe('almacén de progreso: registros simultáneos', () => {
  it('dos registros sin esperar al primero no pierden eventos y conservan el orden', async () => {
    const { progress } = await arrancar(memoria(), { clock: relojFalso() });
    const a = progress
      .getState()
      .record([{ type: 'settings_changed@1', payload: { plan: 'free' } }]);
    const b = progress.getState().record([
      {
        type: 'exercise_answered@1',
        payload: { exerciseId: 'u-saludos-e01', correct: false, mode: 'lesson' },
      },
    ]);
    const c = progress.getState().record([
      {
        type: 'exercise_answered@1',
        payload: { exerciseId: 'u-saludos-e02', correct: false, mode: 'lesson' },
      },
    ]);
    await Promise.all([a, b, c]);
    expect(progress.getState().events.map((e) => e.type)).toEqual([
      'settings_changed@1',
      'exercise_answered@1',
      'exercise_answered@1',
    ]);
    expect(progress.getState().progress.hearts).toBe(3);
  });

  it('un fallo al guardar no impide los registros siguientes', async () => {
    const m = memoria();
    const services = await arrancar(m, { clock: relojFalso() });
    const original = m.storage.setItem;
    m.storage.setItem = () => {
      throw new Error('cuota');
    };
    // el almacenamiento local cae a memoria, así que registrar sigue funcionando
    await services.progress
      .getState()
      .record([{ type: 'purchase@1', payload: { item: 'hearts', costGems: 30 } }]);
    m.storage.setItem = original;
    await services.progress
      .getState()
      .record([{ type: 'settings_changed@1', payload: { plan: 'free' } }]);
    expect(services.progress.getState().events).toHaveLength(2);
  });
});
