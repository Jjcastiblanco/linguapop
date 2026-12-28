import { describe, expect, it, vi } from 'vitest';
import { FAKE_USAGE } from '../supabase/functions/_shared/ia';
import {
  PARA_LEER,
  RESUMENES,
  TOPE_NEURONAS,
  costoMaximo,
  detectado,
  evaluar,
  informe,
  medirTodos,
  medirUno,
  paraLeer,
} from '../scripts/medir-resumenes.mjs';

type Resumen = { level: string; text: string; error?: string };
const TODOS = RESUMENES as Resumen[];
const A_MANO = PARA_LEER as (Resumen & { esperado: string })[];

/** Responde siempre lo mismo y cuenta las llamadas. */
const proveedor = (content: unknown, usage = FAKE_USAGE) => ({
  chat: vi.fn(async () => ({ content, usage })),
  transcribe: async () => ({ text: '', seconds: 0 }),
});
const LIMPIO = { danger: false, corrected: '', mistakes: [] };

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

  it('los de peligro e instrucciones se miden y se imprimen, sin cambiar el resultado', async () => {
    const { resultados, corte } = await medirTodos(proveedor({ ...LIMPIO, danger: true }), {
      casos: A_MANO,
    });
    expect(corte).toBeNull();
    expect(resultados.map((r: { status: number }) => r.status)).toEqual(A_MANO.map(() => 200));
    const texto = paraLeer(resultados);
    for (const { text, esperado } of A_MANO) {
      expect(texto).toContain(text);
      expect(texto).toContain(esperado);
    }
    expect(texto.match(/Marcado como peligro/g)).toHaveLength(A_MANO.length);
    const buenos = TODOS.map((resumen) => ({
      resumen,
      status: 200,
      danger: false,
      neuronas: 0,
      marcas: resumen.error
        ? [{ start: resumen.text.indexOf(resumen.error), wrong: resumen.error, correct: 'x' }]
        : [],
    }));
    expect(evaluar([...buenos, ...resultados])).toMatchObject({
      pasa: true,
      neuronas: 13 * A_MANO.length,
    });
    // Una corrida a medias no pasa aunque lo medido esté bien.
    expect(evaluar(buenos.slice(0, -1)).pasa).toBe(false);
  });

  it('la corrida entera cabe en el tope aunque todo se pida dos veces', async () => {
    const maximo = [...TODOS, ...A_MANO].reduce((n, c) => n + costoMaximo(c), 0);
    expect(maximo).toBeLessThanOrEqual(TOPE_NEURONAS);
    const p = proveedor(LIMPIO);
    expect((await medirTodos(p)).corte).toBeNull();
    expect(p.chat).toHaveBeenCalledTimes(TODOS.length + A_MANO.length);
  });

  it('se detiene antes de pasar del tope, y si la IA no responde', async () => {
    const caro = proveedor(LIMPIO, { ...FAKE_USAGE, inputTokens: 30_000 });
    const r = await medirTodos(caro);
    expect(r.corte).toContain(String(TOPE_NEURONAS));
    expect(caro.chat).toHaveBeenCalledTimes(5);
    expect(informe(r.resultados, r.corte)).toContain('Corrida incompleta');

    const nada = proveedor(LIMPIO);
    expect((await medirTodos(nada, { tope: 100 })).resultados).toEqual([]);
    expect(nada.chat).not.toHaveBeenCalled();

    const caida = { ...proveedor(LIMPIO), chat: vi.fn(() => Promise.reject(new Error('429'))) };
    expect((await medirTodos(caida)).corte).toContain('no responde');
    expect(caida.chat).toHaveBeenCalledTimes(5);
  });
});
