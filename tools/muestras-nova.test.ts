import { describe, expect, it } from 'vitest';
// @ts-expect-error módulo .mjs de herramienta, sin tipos
import { MUESTRAS, correrMuestra, informe } from '../scripts/muestras-nova.mjs';
import { FAKE_NOTE, fakeProvider } from '../supabase/functions/_shared/ia';

describe('muestras de Nova', () => {
  it('son 10, cubren los seis niveles e incluyen una charla con inmersión', () => {
    expect(MUESTRAS).toHaveLength(10);
    const niveles = new Set(MUESTRAS.map((m: { level: string }) => m.level));
    expect([...niveles].sort()).toEqual(['A1', 'A2', 'B1', 'B2', 'C1', 'C2']);
    expect(MUESTRAS.some((m: { language?: string }) => m.language === 'en')).toBe(true);
  });

  it('el turno que sigue a una corrección es el intento, y el informe muestra la explicación', async () => {
    const muestra = {
      level: 'B1',
      topic: 't-presentarse',
      busca: 'x',
      dice: ['hi [[error]]', 'again [[error]]', 'bye'],
    };
    const turnos = await correrMuestra(muestra, fakeProvider);
    expect(turnos.map((t: { step: string }) => t.step)).toEqual(['ask', 'none', 'none']);
    expect(turnos[1].note).toBe(FAKE_NOTE);
    expect(informe([{ muestra, turnos }])).toContain(FAKE_NOTE);
  });
});
