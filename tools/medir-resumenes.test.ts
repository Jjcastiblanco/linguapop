import { describe, expect, it } from 'vitest';
import { FAKE_USAGE } from '../supabase/functions/_shared/ia';
import { RESUMENES, detectado, evaluar, informe, medirUno } from '../scripts/medir-resumenes.mjs';

type Resumen = { level: string; text: string; error?: string };
const TODOS = RESUMENES as Resumen[];

describe('medición del resumen', () => {
  it('son 8 correctos y 12 con un error que está escrito una sola vez', () => {
    expect(TODOS.filter((r) => !r.error)).toHaveLength(8);
    const conError = TODOS.filter((r) => r.error);
    expect(conError).toHaveLength(12);
    for (const { text, error } of conError) {
      expect(text.match(new RegExp(`\\b${error}\\b`, 'g')), text).toHaveLength(1);
    }
  });

  it('pasa solo sin marcas en los correctos y con 10 de 12 detectados', () => {
    const con = (detecta: number, marcaBueno = false) => {
      let n = 0;
      return TODOS.map((resumen) => {
        const marca = resumen.error ? n++ < detecta : marcaBueno;
        const wrong = resumen.error ?? resumen.text.slice(0, 4);
        const marcas = marca ? [{ start: resumen.text.indexOf(wrong), wrong, correct: 'x' }] : [];
        return { resumen, status: 200, danger: false, neuronas: 90, marcas };
      });
    };
    expect(evaluar(con(10))).toMatchObject({ pasa: true, detectados: 10, neuronas: 1800 });
    expect(evaluar(con(9)).pasa).toBe(false);
    expect(evaluar(con(12, true)).pasa).toBe(false);
    expect(evaluar(con(12).map((r) => ({ ...r, status: 503 }))).pasa).toBe(false);
    expect(informe(con(10))).toContain('PASA');
  });

  it('mide con la misma lectura que la función', async () => {
    const resumen = TODOS.find((r) => r.error === 'buyed')!;
    const provider = {
      chat: async () => ({
        content: {
          danger: false,
          corrected: resumen.text.replace('buyed', 'bought'),
          mistakes: [{ quote: 'he buyed', correct: 'he bought', hint: 'Pasado irregular.' }],
        },
        usage: FAKE_USAGE,
      }),
      transcribe: async () => ({ text: '', seconds: 0 }),
    };
    const r = await medirUno(resumen, provider);
    expect(r).toMatchObject({ status: 200, neuronas: 13 });
    expect(detectado(resumen, r.marcas)).toBe(true);
  });
});
