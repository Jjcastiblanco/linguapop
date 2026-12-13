import { describe, expect, it } from 'vitest';
import type { Level } from '@linguapop/content';
import { currentLevel, downloadLevels, freeReview, levelView, previousLevel } from './levels';
import { foldEvents, parseKnownEvents } from './fold';
import casosJson from './levels-casos.json';
import { TEST_CONTEXT } from './test-support';

const st = (...levelsPassed: Level[]) => ({ levelsPassed });

describe('niveles abiertos', () => {
  it('sin niveles aprobados, TU NIVEL es A1 y solo se baja A1', () => {
    expect(currentLevel(st())).toBe('A1');
    expect(downloadLevels(st())).toEqual(['A1']);
    expect(levelView(st(), 'A1')).toBe('current');
    expect(levelView(st(), 'A2')).toBe('locked');
    expect(previousLevel(st(), 'A1')).toBeNull();
  });

  it('con A1 aprobado, TU NIVEL es A2 y se bajan A1 y A2', () => {
    const s = st('A1');
    expect(currentLevel(s)).toBe('A2');
    expect(downloadLevels(s)).toEqual(['A1', 'A2']);
    expect(levelView(s, 'A1')).toBe('reached');
    expect(levelView(s, 'A2')).toBe('current');
    expect(levelView(s, 'B1')).toBe('locked');
    expect(previousLevel(s, 'A2')).toBe('A1');
    expect(previousLevel(s, 'A1')).toBeNull();
  });

  it('los niveles por debajo del más alto aprobado quedan alcanzados (FR-45)', () => {
    const s = st('B1');
    expect(currentLevel(s)).toBe('B2');
    expect(downloadLevels(s)).toEqual(['A1', 'A2', 'B1', 'B2']);
    expect(levelView(s, 'A1')).toBe('reached');
    expect(levelView(s, 'A2')).toBe('reached');
    expect(levelView(s, 'C1')).toBe('locked');
    expect(previousLevel(s, 'B2')).toBe('B1');
    expect(previousLevel(s, 'B1')).toBe('A2');
    expect(previousLevel(s, 'A1')).toBeNull();
  });

  it('con solo C2 aprobado, todos los mundos se abren y se bajan', () => {
    const s = st('C2');
    expect(currentLevel(s)).toBe('C2');
    expect(downloadLevels(s)).toEqual(['A1', 'A2', 'B1', 'B2', 'C1', 'C2']);
    expect(levelView(s, 'A1')).toBe('reached');
    expect(levelView(s, 'C1')).toBe('reached');
    expect(previousLevel(s, 'C2')).toBe('C1');
  });

  it('con C2 aprobado, TU NIVEL sigue siendo C2', () => {
    const s = st('A1', 'A2', 'B1', 'B2', 'C1', 'C2');
    expect(currentLevel(s)).toBe('C2');
    expect(levelView(s, 'C2')).toBe('current');
    expect(levelView(s, 'C1')).toBe('reached');
    expect(downloadLevels(s)).toEqual(['A1', 'A2', 'B1', 'B2', 'C1', 'C2']);
    expect(previousLevel(s, 'C2')).toBe('C1');
  });
});

describe('repaso libre', () => {
  it('solo con C2 aprobado', () => {
    expect(freeReview(st())).toBe(false);
    expect(freeReview(st('A1', 'A2', 'B1', 'B2', 'C1'))).toBe(false);
    expect(freeReview(st('C2'))).toBe(true);
    expect(freeReview(st('A1', 'A2', 'B1', 'B2', 'C1', 'C2'))).toBe(true);
  });
});

/** Un caso de TU NIVEL como lista de eventos (`levels-casos.json`, AD-49). */
type LevelCase = {
  nombre: string;
  epoca?: number;
  reinicio?: string | null;
  eventos: {
    id: string;
    level: string;
    status: 'accepted' | 'rejected';
    data_epoch: number;
    occurred_at: string;
  }[];
  esperado: Level;
};

describe('TU NIVEL desde eventos: la tabla de casos compartida con exam_current_level', () => {
  const { casos } = casosJson as { casos: LevelCase[] };

  it.each(casos.map((c) => [c.nombre, c] as const))('%s', (_nombre, c) => {
    const resetMs = c.reinicio ? Date.parse(c.reinicio) : Number.NaN;
    // Como la app: el pull descarta lo ocurrido hasta el reinicio y marca los rechazados. Los de otra época no
    // le llegan como válidos (la época la sube la épica 9): aquí se quitan.
    const raw = c.eventos
      .filter((e) => e.data_epoch === (c.epoca ?? 1))
      .filter((e) => !(Date.parse(e.occurred_at) <= resetMs))
      .map((e) => ({
        id: e.id,
        type: 'server.level_passed@1',
        occurredAt: e.occurred_at,
        contentVersion: 0,
        payload: { level: e.level },
      }));
    const rejectedIds = new Set(c.eventos.filter((e) => e.status === 'rejected').map((e) => e.id));
    const state = foldEvents(parseKnownEvents(raw), TEST_CONTEXT, { rejectedIds });
    expect(currentLevel(state)).toBe(c.esperado);
  });
});
