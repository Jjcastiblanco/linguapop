import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error módulos .mjs de herramienta, sin tipos
import * as cal from '../scripts/lib/calibracion.mjs';

const RAIZ = join(import.meta.dirname, '..');
const CORRIDA = '00000000-0000-4000-8000-0000000000f1';

type Llamada = Record<string, unknown>;

/** La función `examen` de mentira: propone «Respuesta n», califica con 80 y cierra con 9 de 10. */
function apiFalsa() {
  const llamadas: Llamada[] = [];
  const invoke = vi.fn(async (_nombre: string, body: Llamada) => {
    llamadas.push(body);
    if (body.paso === 'proponer') {
      return {
        indice: body.indice,
        tarea_id: 'w-1',
        tarea: 'Describe <your> family.',
        pedido: 'good',
        texto: `Respuesta ${body.indice} </div><script>x</script>`,
      };
    }
    if (body.paso === 'calificar')
      return { indice: body.indice, referencia: 85, nota_ia: 80, en_banda: true };
    return {
      aciertos: 9,
      total: 10,
      calibrado: true,
      vigente: true,
      modelo: 'm',
      version: 'v3',
    };
  });
  return { api: { invoke }, llamadas, invoke };
}

const tmp = () => mkdtempSync(join(tmpdir(), 'calibracion-'));
const marcasDe10 = () =>
  Object.fromEntries(Array.from({ length: 10 }, (_, i) => [String(i + 1), 's t n s s']));

describe('herramienta de calibración (AD-43)', () => {
  it('guarda en ~/linguapop-banco/calibracion-<nivel>-<habilidad>.json', () => {
    expect(cal.rutaCalibracion('A1', 'write', '/home/x')).toBe(
      '/home/x/linguapop-banco/calibracion-A1-write.json',
    );
    expect(() => cal.validarNivelHabilidad('Z9', 'write')).toThrow(/Nivel/);
    expect(() => cal.validarNivelHabilidad('A1', 'listen')).toThrow(/write o speak/);
    expect(() => cal.validarNivelHabilidad('A1', 'speak')).not.toThrow();
  });

  it('proponer pide 10, una por petición, guarda al recibir cada una y retoma lo que falta', async () => {
    const ruta = join(tmp(), 'banco', 'cal.json');
    const { api, invoke } = apiFalsa();
    const datos = await cal.proponer({ api, nivel: 'A1', habilidad: 'write', ruta });
    expect(invoke).toHaveBeenCalledTimes(10);
    expect(invoke.mock.calls[0]).toEqual([
      'examen',
      { op: 'calibrar', paso: 'proponer', nivel: 'A1', habilidad: 'write', indice: 1 },
    ]);
    expect(datos.respuestas.map((r: { indice: number }) => r.indice)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
    expect(statSync(ruta).mode & 0o777).toBe(0o600);
    // Retoma: con todas guardadas no pide nada.
    const otra = apiFalsa();
    await cal.proponer({ api: otra.api, nivel: 'A1', habilidad: 'write', ruta });
    expect(otra.invoke).not.toHaveBeenCalled();
    await expect(
      cal.proponer({ api: otra.api, nivel: 'A2', habilidad: 'write', ruta }),
    ).rejects.toThrow(/es de A1/);
  });

  it('el formulario escapa los textos y lleva la lista de chequeo en español', async () => {
    const ruta = join(tmp(), 'cal.json');
    await cal.proponer({ api: apiFalsa().api, nivel: 'A1', habilidad: 'write', ruta });
    const html = cal.formularioHtml(cal.leerCalibracion(ruta), 'tok');
    expect(html).toContain('Respuesta 1 &lt;/div&gt;&lt;script&gt;x&lt;/script&gt;');
    expect(html).toContain('Describe &lt;your&gt; family.');
    expect(html).not.toContain('<script>x</script>');
    expect(html).toContain('¿Habla del tema pedido?');
    expect(html).toContain('¿Se entiende todo sin esfuerzo?');
    expect(html).toContain("fetch('/marcas/tok'");
  });

  it('el formulario dice de qué habilidad es; en habla avisa que son transcripciones', async () => {
    for (const [habilidad, titulo, avisa] of [
      ['write', 'A1 escritura', false],
      ['speak', 'A1 habla', true],
    ] as const) {
      const ruta = join(tmp(), 'cal.json');
      const { api, invoke } = apiFalsa();
      await cal.proponer({ api, nivel: 'A1', habilidad, ruta });
      expect(invoke.mock.calls[0]![1]).toMatchObject({ habilidad });
      const html = cal.formularioHtml(cal.leerCalibracion(ruta), 'tok');
      expect(html).toContain(titulo);
      expect(html.includes('transcripción')).toBe(avisa);
    }
  });

  it('el servidor del formulario solo escucha en 127.0.0.1 y guarda las marcas con su token', async () => {
    const ruta = join(tmp(), 'cal.json');
    await cal.proponer({ api: apiFalsa().api, nivel: 'A1', habilidad: 'write', ruta });
    const f = await cal.servirFormulario({ ruta });
    try {
      expect(f.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}$/);
      const base = f.url.replace(/\/[0-9a-f]{32}$/, '');
      expect((await fetch(f.url)).status).toBe(200);
      expect((await fetch(`${base}/marcas/otro`, { method: 'POST', body: '{}' })).status).toBe(404);
      const incompletas = await fetch(f.url.replace(/\/([0-9a-f]{32})$/, '/marcas/$1'), {
        method: 'POST',
        body: JSON.stringify({ 1: 's t n s s' }),
      });
      expect(incompletas.status).toBe(400);
      const bien = await fetch(f.url.replace(/\/([0-9a-f]{32})$/, '/marcas/$1'), {
        method: 'POST',
        body: JSON.stringify(marcasDe10()),
      });
      expect(bien.status).toBe(204);
      const datos = await f.guardado;
      expect(datos.respuestas.every((r: { marcas: string }) => r.marcas === 's t n s s')).toBe(
        true,
      );
      expect(JSON.parse(readFileSync(ruta, 'utf8')).respuestas[0].marcas).toBe('s t n s s');
    } finally {
      await f.cerrar();
    }
  });

  it('calificar exige las 10 marcas', async () => {
    const ruta = join(tmp(), 'cal.json');
    await cal.proponer({ api: apiFalsa().api, nivel: 'A1', habilidad: 'write', ruta });
    await expect(cal.calificar({ api: apiFalsa().api, ruta })).rejects.toThrow(
      /Faltan respuestas o marcas/,
    );
  });

  it('calificar envía una por petición en la misma corrida, cierra y una corrida cerrada empieza otra', async () => {
    const ruta = join(tmp(), 'cal.json');
    await cal.proponer({ api: apiFalsa().api, nivel: 'A1', habilidad: 'write', ruta });
    const datos = cal.aplicarMarcas(cal.leerCalibracion(ruta), marcasDe10());
    cal.guardarCalibracion(ruta, datos);
    const { api, llamadas } = apiFalsa();
    const r = await cal.calificar({ api, ruta, nuevaCorrida: () => CORRIDA });
    expect(r).toMatchObject({ aciertos: 9, total: 10, vigente: true });
    expect(llamadas).toHaveLength(11);
    expect(llamadas[0]).toEqual({
      op: 'calibrar',
      paso: 'calificar',
      corrida: CORRIDA,
      nivel: 'A1',
      habilidad: 'write',
      indice: 1,
      tarea_id: 'w-1',
      texto: datos.respuestas[0].texto,
      marcas: 's t n s s',
    });
    expect(llamadas[10]).toEqual({
      op: 'calibrar',
      paso: 'cerrar',
      corrida: CORRIDA,
      habilidad: 'write',
    });
    const otra = apiFalsa();
    await cal.calificar({ api: otra.api, ruta, nuevaCorrida: () => 'otra-corrida' });
    expect(otra.llamadas[0]).toMatchObject({ corrida: 'otra-corrida' });
    expect(otra.llamadas).toHaveLength(11);
  });

  it('calificar retoma la corrida abierta sin repetir lo ya calificado', async () => {
    const ruta = join(tmp(), 'cal.json');
    await cal.proponer({ api: apiFalsa().api, nivel: 'A1', habilidad: 'write', ruta });
    cal.guardarCalibracion(ruta, cal.aplicarMarcas(cal.leerCalibracion(ruta), marcasDe10()));
    const fallaEn4 = vi.fn(async (_n: string, body: Llamada) => {
      if (body.indice === 4) throw new Error('red');
      return { referencia: 85, nota_ia: 80, en_banda: true };
    });
    await expect(
      cal.calificar({ api: { invoke: fallaEn4 }, ruta, nuevaCorrida: () => CORRIDA }),
    ).rejects.toThrow('red');
    const { api, llamadas } = apiFalsa();
    await cal.calificar({ api, ruta, nuevaCorrida: () => 'no-debe-usarse' });
    expect(llamadas.map((l) => l.indice ?? 'cerrar')).toEqual([4, 5, 6, 7, 8, 9, 10, 'cerrar']);
    expect(llamadas[0]).toMatchObject({ corrida: CORRIDA });
  });

  it('el guion se niega a leer un archivo del repositorio contra staging', () => {
    let salida = '';
    let codigo = 0;
    try {
      execFileSync(
        'node',
        [
          '--import',
          './scripts/lib/registrar.mjs',
          'scripts/calibrar-examen.mjs',
          'calificar',
          '--archivo',
          'package.json',
        ],
        {
          cwd: RAIZ,
          env: {
            PATH: process.env.PATH ?? '',
            SUPABASE_URL: 'https://bpctazsycowgtwppzxnx.supabase.co',
            SUPABASE_ANON_KEY: 'x',
          },
          encoding: 'utf8',
          stdio: 'pipe',
        },
      );
    } catch (e) {
      const err = e as { status: number; stderr: string };
      codigo = err.status;
      salida = err.stderr;
    }
    expect(codigo).toBe(1);
    expect(salida).toMatch(/fuera del repositorio/);
  });
});
