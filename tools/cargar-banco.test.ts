import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error módulos .mjs de herramienta, sin tipos
import {
  cargarBanco,
  dentroDe,
  esLocal,
  leerBanco,
  rutaPermitida,
  urlValida,
} from '../scripts/lib/banco.mjs';

const RAIZ = join(import.meta.dirname, '..');
const JUGUETE = join(RAIZ, 'scripts/fixtures/banco-juguete.json');
const STAGING = 'https://bpctazsycowgtwppzxnx.supabase.co';
const LOCAL = 'http://127.0.0.1:54321';

describe('cargar el banco del examen (AD-47)', () => {
  it('distingue la base local de un proyecto alojado', () => {
    expect(esLocal(LOCAL)).toBe(true);
    expect(esLocal('http://localhost:54321')).toBe(true);
    expect(esLocal(STAGING)).toBe(false);
    expect(esLocal('http://127.0.0.1.evil.com')).toBe(false);
    expect(urlValida(STAGING)).toBe(true);
    expect(urlValida(LOCAL)).toBe(true);
    expect(urlValida('http://proyecto.supabase.co')).toBe(false);
  });

  it('se niega a leer una ruta dentro del repositorio salvo contra la base local', () => {
    expect(() => rutaPermitida(JUGUETE, RAIZ, STAGING)).toThrow(/fuera del repositorio/);
    expect(() => rutaPermitida(join(RAIZ, 'otra/cosa.json'), RAIZ, STAGING)).toThrow(
      /fuera del repositorio/,
    );
    expect(rutaPermitida(JUGUETE, RAIZ, LOCAL)).toBe(JUGUETE);
    const fuera = join(mkdtempSync(join(tmpdir(), 'banco-')), 'A1.json');
    expect(rutaPermitida(fuera, RAIZ, STAGING)).toBe(fuera);
    expect(() => rutaPermitida(undefined, RAIZ, LOCAL)).toThrow(/--archivo/);
    expect(dentroDe(join(RAIZ, '..', 'otro'), RAIZ)).toBe(false);
  });

  it('el guion termina con error antes de conectarse si el banco está en el repositorio', () => {
    let salida = '';
    let codigo = 0;
    try {
      execFileSync('node', ['scripts/cargar-banco.mjs', '--archivo', JUGUETE], {
        cwd: RAIZ,
        env: { PATH: process.env.PATH ?? '', SUPABASE_URL: STAGING, SUPABASE_ANON_KEY: 'x' },
        encoding: 'utf8',
        stdio: 'pipe',
      });
    } catch (e) {
      const err = e as { status: number; stderr: string };
      codigo = err.status;
      salida = err.stderr;
    }
    expect(codigo).toBe(1);
    expect(salida).toMatch(/fuera del repositorio/);
  });

  it('lee el banco y exige una lista de preguntas', () => {
    expect(leerBanco(JUGUETE).items).toHaveLength(30);
    const dir = mkdtempSync(join(tmpdir(), 'banco-'));
    writeFileSync(join(dir, 'vacio.json'), '{"items": []}');
    writeFileSync(join(dir, 'roto.json'), '{');
    expect(() => leerBanco(join(dir, 'vacio.json'))).toThrow(/al menos una pregunta/);
    expect(() => leerBanco(join(dir, 'roto.json'))).toThrow(/No se pudo leer/);
  });

  it('carga con la sesión por exam_load_bank', async () => {
    const api = { rpc: vi.fn(async () => ({ nuevas: 30, sin_cambios: 0, por_nivel: {} })) };
    const banco = leerBanco(JUGUETE);
    expect(await cargarBanco({ api, banco })).toMatchObject({ nuevas: 30 });
    expect(api.rpc).toHaveBeenCalledWith('exam_load_bank', { p_bank: banco });
  });
});

describe('el banco de juguete', () => {
  const banco = JSON.parse(readFileSync(JUGUETE, 'utf8')) as {
    items: { id: string; level: string; skill: string; kind: string; options: unknown[] }[];
  };

  it('tiene 3 × 8 preguntas de lectura A1 del examen, con 4 opciones', () => {
    const lectura = banco.items.filter((i) => i.skill === 'read');
    expect(lectura).toHaveLength(24);
    for (const i of lectura) {
      expect([i.level, i.kind]).toEqual(['A1', 'examen']);
      expect(i.options).toHaveLength(4);
    }
    for (const i of banco.items) expect(i.id).toMatch(/^juguete-/);
  });

  it('y 3 × 2 tareas de escritura A1 del examen, sin opciones ni clave (historia 5)', () => {
    const escritura = banco.items.filter((i) => i.skill === 'write');
    expect(escritura).toHaveLength(6);
    for (const i of escritura) {
      expect([i.level, i.kind]).toEqual(['A1', 'examen']);
      expect(i).not.toHaveProperty('options');
      expect(i).not.toHaveProperty('answer');
    }
  });

  it('es el único banco del repositorio', () => {
    const archivos = (dir: string): string[] =>
      readdirSync(dir).flatMap((nombre) => {
        if (['node_modules', '.git', '_bmad-output', '_bmad', 'dist', 'android'].includes(nombre))
          return [];
        const ruta = join(dir, nombre);
        return statSync(ruta).isDirectory() ? archivos(ruta) : [ruta];
      });
    const bancos = archivos(RAIZ)
      .filter((r) => r.endsWith('.json'))
      .filter(
        (r) =>
          /"answer"\s*:/.test(readFileSync(r, 'utf8')) &&
          /"kind"\s*:\s*"(examen|simulacro)"/.test(readFileSync(r, 'utf8')),
      );
    expect(bancos.map((r) => r.slice(RAIZ.length + 1))).toEqual([
      'scripts/fixtures/banco-juguete.json',
    ]);
  });
});
