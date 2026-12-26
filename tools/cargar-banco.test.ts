import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_VOICE } from '../packages/content/src/audio';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error módulos .mjs de herramienta, sin tipos
import {
  AUDIO_JUGUETE,
  MAX_AUDIO_BYTES,
  VOZ_EXAMEN,
  cargarBanco,
  dentroDe,
  esLocal,
  esMp3,
  leerBanco,
  rutaAudio,
  rutaPermitida,
  sintetizarJuguete,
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
    expect(leerBanco(JUGUETE).items).toHaveLength(120);
    const dir = mkdtempSync(join(tmpdir(), 'banco-'));
    writeFileSync(join(dir, 'vacio.json'), '{"items": []}');
    writeFileSync(join(dir, 'roto.json'), '{');
    expect(() => leerBanco(join(dir, 'vacio.json'))).toThrow(/al menos una pregunta/);
    expect(() => leerBanco(join(dir, 'roto.json'))).toThrow(/No se pudo leer/);
  });

  it('carga con la sesión por exam_load_bank', async () => {
    const api = { rpc: vi.fn(async () => ({ nuevas: 6, sin_cambios: 0, por_nivel: {} })) };
    const banco = {
      items: leerBanco(JUGUETE).items.filter((i: { skill: string }) => i.skill !== 'listen'),
    };
    expect(await cargarBanco({ api, banco })).toMatchObject({ nuevas: 6 });
    expect(api.rpc).toHaveBeenCalledWith('exam_load_bank', { p_bank: banco });
  });
});

describe('audio de la escucha (historia 3)', () => {
  const MP3 = readFileSync(AUDIO_JUGUETE);
  type Item = { id: string; skill: string; transcript?: string; audio?: string };

  function apiFalsa(existentes: Map<string, Buffer> = new Map()) {
    const subidos = new Map<string, Buffer>();
    const orden: string[] = [];
    const api = {
      uploadExamAudio: vi.fn(async (nombre: string, bytes: Buffer) => {
        orden.push(`subir ${nombre}`);
        if (existentes.has(nombre)) return 'existente';
        subidos.set(nombre, bytes);
        return 'subido';
      }),
      rpc: vi.fn(async (_n: string, _a: { p_bank: { items: Item[] } }) => {
        orden.push('rpc');
        return { nuevas: 120, sin_cambios: 0 };
      }),
    };
    return { api, subidos, orden };
  }

  it('la voz es la del curso y el nombre es un hash opaco de frase, voz y velocidad', () => {
    expect(VOZ_EXAMEN).toBe(DEFAULT_VOICE);
    const nombre = rutaAudio('Tom has 2 dogs.');
    expect(nombre).toMatch(/^[0-9a-f]{64}\.mp3$/);
    expect(rutaAudio('  Tom   has 2 dogs. ')).toBe(nombre);
    expect(rutaAudio('Tom has 3 dogs.')).not.toBe(nombre);
    expect(rutaAudio('Tom has 2 dogs.', 'am_michael')).not.toBe(nombre);
    expect(nombre).not.toMatch(/tom|dogs/i);
  });

  it('sube el audio de cada escucha antes de cargar y pone su nombre en el banco', async () => {
    const { api, subidos, orden } = apiFalsa();
    const sintetizar = vi.fn(sintetizarJuguete());
    const banco = leerBanco(JUGUETE);
    await cargarBanco({ api, banco, sintetizar });
    const escuchas = (banco.items as Item[]).filter((i) => i.skill === 'listen');
    expect(sintetizar).toHaveBeenCalledTimes(48);
    expect(sintetizar).toHaveBeenCalledWith({
      text: 'I have 2 dogs at home.',
      speed: 'normal',
      voice: VOZ_EXAMEN,
    });
    expect(subidos.size).toBe(48);
    expect(orden.at(-1)).toBe('rpc');
    const enviado = api.rpc.mock.calls[0]![1].p_bank.items;
    expect(enviado).toHaveLength(120);
    for (const item of enviado.filter((i) => i.skill === 'listen')) {
      expect(item.audio).toBe(rutaAudio(item.transcript!));
      expect(subidos.get(item.audio!)!.equals(MP3)).toBe(true);
    }
    expect(enviado.filter((i) => i.skill !== 'listen' && 'audio' in i)).toEqual([]);
    expect(escuchas.every((i) => !('audio' in i))).toBe(true);
  });

  it('si el nombre ya existe (aunque Kokoro hoy codifique distinto) lo da por subido y carga', async () => {
    const banco = { items: leerBanco(JUGUETE).items.slice(24, 25) };
    const nombre = rutaAudio((banco.items[0] as Item).transcript!);
    const { api } = apiFalsa(new Map([[nombre, Buffer.from('otra codificación')]]));
    await cargarBanco({ api, banco, sintetizar: sintetizarJuguete() });
    expect(api.uploadExamAudio).toHaveBeenCalledWith(nombre, MP3);
    expect(api.rpc.mock.calls[0]![1].p_bank.items[0]!.audio).toBe(nombre);
  });

  it('sin transcript, sin sintetizador o con un audio que no es MP3 o pasa de 1 MiB no carga', async () => {
    const escucha = leerBanco(JUGUETE).items[24] as Item;
    const { api } = apiFalsa();
    await expect(
      cargarBanco({
        api,
        banco: { items: [{ ...escucha, transcript: ' ' }] },
        sintetizar: sintetizarJuguete(),
      }),
    ).rejects.toThrow(/no trae transcript/);
    await expect(cargarBanco({ api, banco: { items: [escucha] } })).rejects.toThrow(
      /falta con qué generar/,
    );
    await expect(
      cargarBanco({
        api,
        banco: { items: [escucha] },
        sintetizar: async () => Buffer.from('hola'),
      }),
    ).rejects.toThrow(/no es un MP3/);
    await expect(
      cargarBanco({
        api,
        banco: { items: [escucha] },
        sintetizar: async () => Buffer.concat([MP3, Buffer.alloc(MAX_AUDIO_BYTES)]),
      }),
    ).rejects.toThrow(/no es un MP3/);
    expect(api.uploadExamAudio).not.toHaveBeenCalled();
    expect(api.rpc).not.toHaveBeenCalled();
  });

  it('el MP3 de juguete es un MP3 pequeño', () => {
    expect(esMp3(MP3)).toBe(true);
    expect(MP3.length).toBeLessThan(16 * 1024);
  });

  it('el audio de juguete solo se sube a la base local', () => {
    let salida = '';
    try {
      const fuera = join(mkdtempSync(join(tmpdir(), 'banco-')), 'A1.json');
      writeFileSync(fuera, '{"items": [{}]}');
      execFileSync('node', ['scripts/cargar-banco.mjs', '--archivo', fuera, '--audio-juguete'], {
        cwd: RAIZ,
        env: { PATH: process.env.PATH ?? '', SUPABASE_URL: STAGING, SUPABASE_ANON_KEY: 'x' },
        encoding: 'utf8',
        stdio: 'pipe',
      });
    } catch (e) {
      salida = (e as { stderr: string }).stderr;
    }
    expect(salida).toMatch(/solo se sube a la base local/);
  });
});

describe('el banco de juguete', () => {
  const banco = JSON.parse(readFileSync(JUGUETE, 'utf8')) as {
    items: {
      id: string;
      level: string;
      skill: string;
      kind: string;
      question: string;
      transcript?: string;
      options: unknown[];
    }[];
  };

  const de = (kind: string, skill: string) =>
    banco.items.filter((i) => i.kind === kind && i.skill === skill);

  describe.each(['examen', 'simulacro'])('del %s', (kind) => {
    it('tiene 3 × 8 preguntas de escucha A1, con 4 opciones y frases distintas (historia 3)', () => {
      const escucha = de(kind, 'listen');
      expect(escucha).toHaveLength(24);
      for (const i of escucha) {
        expect(i.level).toBe('A1');
        expect(i.options).toHaveLength(4);
        expect(typeof i.transcript).toBe('string');
        expect(i).not.toHaveProperty('passage');
        expect(i).not.toHaveProperty('audio');
      }
      expect(new Set(escucha.map((i) => i.transcript)).size).toBe(24);
    });

    it('tiene 3 × 8 preguntas de lectura A1, con 4 opciones', () => {
      const lectura = de(kind, 'read');
      expect(lectura).toHaveLength(24);
      for (const i of lectura) {
        expect(i.level).toBe('A1');
        expect(i.options).toHaveLength(4);
      }
    });

    it('y 3 × 2 tareas de escritura y de habla A1, sin opciones ni clave (historias 5 y 6)', () => {
      expect([de(kind, 'write').length, de(kind, 'speak').length]).toEqual([6, 6]);
      for (const i of [...de(kind, 'write'), ...de(kind, 'speak')]) {
        expect(i.level).toBe('A1');
        expect(i).not.toHaveProperty('options');
        expect(i).not.toHaveProperty('answer');
      }
    });
  });

  it('examen y simulacro no se cruzan: ids, enunciados y frases distintos (historia 8)', () => {
    for (const i of banco.items) expect(i.id).toMatch(/^juguete-/);
    const unicos = (valores: (string | undefined)[]) => new Set(valores).size;
    expect(banco.items).toHaveLength(120);
    expect(unicos(banco.items.map((i) => i.id))).toBe(120);
    expect(unicos(banco.items.map((i) => i.question))).toBe(120);
    const escucha = banco.items.filter((i) => i.skill === 'listen');
    expect(unicos(escucha.map((i) => i.transcript))).toBe(48);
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

  it('el único audio del examen en el repositorio es el de juguete', () => {
    // Lo que git guardaría (seguido o nuevo sin ignorar). El audio del curso vive en apps/app/public/audio; fuera
    // de ahí, solo el MP3 de juguete: ni MP3 generados ni audio real del examen.
    const audios = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
      cwd: RAIZ,
      encoding: 'utf8',
    })
      .split('\n')
      .filter((r) => /\.(mp3|wav|ogg|m4a|webm)$/i.test(r))
      .filter((r) => !r.startsWith('apps/app/public/audio/'));
    expect(audios).toEqual(['scripts/fixtures/escucha-juguete.mp3']);
  });
});
