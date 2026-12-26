import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';

type Paso = { name?: string; id?: string; env?: Record<string, string>; run?: string; if?: string };
type Trabajo = {
  environment?: string;
  strategy?: { matrix?: { include?: { entorno: string; nombre: string }[] } };
  steps: Paso[];
};
type Flujo = {
  on: { schedule?: { cron: string }[]; workflow_dispatch?: unknown };
  permissions: Record<string, string>;
  jobs: Record<string, Trabajo>;
};

const RAIZ = resolve(import.meta.dirname, '..');
const leer = (nombre: string) => readFileSync(join(RAIZ, '.github/workflows', nombre), 'utf8');
const texto = leer('aviso-apelaciones.yml');
const flujo = load(texto) as Flujo;
const trabajo = flujo.jobs.revisar!;
const pasos = trabajo.steps;
const paso = (nombre: string) => pasos.find((p) => p.name === nombre)!;

/**
 * Corre el guion de un paso con `psql` y `gh` falsos: `psql` responde `$EXISTE` a la pregunta por la función y
 * `$CUENTA` a la cuenta; `gh` lista `$PREVIOS` y anota lo que crea, edita o cierra.
 */
function correr(guion: string, env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'apelaciones-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const escribir = (nombre: string, contenido: string) => {
    writeFileSync(join(bin, nombre), `#!/usr/bin/env bash\n${contenido}\n`);
    chmodSync(join(bin, nombre), 0o755);
  };
  escribir(
    'psql',
    [
      'echo "$@" >> "$DIR/psql"',
      'case "$*" in *to_regprocedure*) echo "$EXISTE";; *) echo "$CUENTA";; esac',
    ].join('\n'),
  );
  escribir(
    'gh',
    [
      'case "$1 $2" in',
      '"issue list") printf "%s\\n" "$@" > "$DIR/listado"; printf "%s" "$PREVIOS";;',
      '"issue create") printf "%s\\n" "$@" > "$DIR/creado";;',
      '"issue edit") printf "%s\\n" "$@" > "$DIR/editado";;',
      '"issue close") printf "%s\\n" "$@" > "$DIR/cerrado";;',
      '*) exit 1;;',
      'esac',
    ].join('\n'),
  );
  const archivo = (nombre: string) =>
    existsSync(join(dir, nombre)) ? readFileSync(join(dir, nombre), 'utf8') : null;
  let codigo = 0;
  let salida: string;
  try {
    salida = execFileSync('bash', ['-e', '-c', guion], {
      env: {
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        DIR: dir,
        GITHUB_OUTPUT: join(dir, 'output'),
        GITHUB_STEP_SUMMARY: join(dir, 'resumen'),
        ...env,
      },
      encoding: 'utf8',
    });
  } catch (e) {
    const err = e as { status: number; stdout: string };
    codigo = err.status;
    salida = err.stdout;
  }
  return { codigo, salida, archivo };
}

describe('aviso de apelaciones (historia 10 del examen)', () => {
  it('corre cada hora y a mano, sin coincidir con el del presupuesto', () => {
    expect(flujo.on.schedule).toEqual([{ cron: '43 * * * *' }]);
    expect(flujo.on).toHaveProperty('workflow_dispatch');
    expect(flujo.permissions).toEqual({ contents: 'read', issues: 'write' });
  });

  it('mismos entornos y mismas comprobaciones que el aviso del presupuesto', () => {
    const otro = (load(leer('aviso-presupuesto.yml')) as Flujo).jobs.revisar!;
    expect(trabajo.environment).toBe(otro.environment);
    expect(trabajo.strategy).toEqual(otro.strategy);
    const credenciales = 'Comprobar credenciales de Supabase';
    expect(paso(credenciales).run).toBe(
      otro.steps
        .find((p) => p.name === credenciales)!
        .run!.replace('no se revisa el presupuesto', 'no se revisan las apelaciones'),
    );
  });

  it('sin secretos nuevos ni interpolados en los guiones', () => {
    const secretos = [...texto.matchAll(/secrets\.(\w+)/g)].map((m) => m[1]);
    expect(new Set(secretos)).toEqual(new Set(['SUPABASE_DB_PASSWORD']));
    for (const p of pasos) expect(p.run ?? '', p.name).not.toMatch(/\$\{\{/);
  });

  describe('la cuenta', () => {
    const contar = paso('Contar las apelaciones');
    const env = {
      SUPABASE_DB_PASSWORD: 'cl@ve/#',
      SUPABASE_PROJECT_REF: 'bpctazsycowgtwppzxnx',
      SUPABASE_POOLER_HOST: 'aws-1-us-east-1.pooler.supabase.com',
      ENTORNO: 'staging',
    };

    it('lee solo la cantidad, por el pooler y con la clave codificada y oculta', () => {
      expect(contar.if).toBe("steps.credenciales.outputs.listas == 'true'");
      const r = correr(contar.run!, { ...env, EXISTE: 't', CUENTA: '3' });
      expect(r.codigo).toBe(0);
      expect(r.salida).toContain('::add-mask::cl%40ve%2F%23');
      expect(contar.run!.indexOf('add-mask')).toBeLessThan(contar.run!.indexOf('psql'));
      expect(r.archivo('psql')).toContain(
        'postgresql://postgres.bpctazsycowgtwppzxnx:cl%40ve%2F%23@aws-1-us-east-1.pooler.supabase.com:5432/postgres',
      );
      expect(r.archivo('output')).toBe('cantidad=3\n');
    });

    it('una base sin la función no falla ni la llama', () => {
      const r = correr(contar.run!, { ...env, EXISTE: 'f', CUENTA: 'no debe leerse' });
      expect(r.codigo).toBe(0);
      expect(r.archivo('output')).toBe('cantidad=0\n');
      expect(r.archivo('psql')).not.toContain('select public.exam_appeals_waiting()');
    });

    it('una respuesta rara falla', () => {
      expect(correr(contar.run!, { ...env, EXISTE: 't', CUENTA: '' }).codigo).not.toBe(0);
    });
  });

  describe('el issue', () => {
    const aviso = paso('Abrir, actualizar o cerrar el aviso');
    const titulo = 'Apelaciones del examen por revisar en staging';
    const env = { ENTORNO: 'staging', CANTIDAD: '2' };
    const abiertos = (...issues: { number: number; title: string; body: string }[]) =>
      JSON.stringify(issues);

    it('sin credenciales no corre', () => {
      expect(aviso.if).toBe("steps.credenciales.outputs.listas == 'true'");
    });

    it('sin ninguna, cierra el que esté abierto y no abre otro', () => {
      const previo = { number: 7, title: titulo, body: 'vieja' };
      const r = correr(aviso.run!, { ...env, CANTIDAD: '0', PREVIOS: abiertos(previo) });
      expect(r.codigo).toBe(0);
      expect(r.archivo('cerrado')).toBe('issue\nclose\n7\n');
      const nada = correr(aviso.run!, { ...env, CANTIDAD: '0', PREVIOS: abiertos() });
      expect(nada.codigo).toBe(0);
      for (const x of [r, nada]) {
        expect(x.archivo('creado')).toBeNull();
        expect(x.archivo('editado')).toBeNull();
      }
      expect(nada.archivo('cerrado')).toBeNull();
    });

    it('sin uno abierto, abre uno con la cantidad y el guion', () => {
      const otro = { number: 1, title: titulo.replace('staging', 'produccion'), body: '' };
      const r = correr(aviso.run!, { ...env, PREVIOS: abiertos(otro) });
      expect(r.codigo).toBe(0);
      expect(r.archivo('listado')).toMatch(/--state\nopen/);
      const creado = r.archivo('creado')!;
      expect(creado).toContain(`--title\n${titulo}\n`);
      expect(creado).toContain('en **staging**: **2**.');
      expect(creado).toContain('`supabase/guiones/apelaciones.sql`');
      expect(r.archivo('editado')).toBeNull();
    });

    it('con uno abierto, le actualiza la cantidad; si no cambió, no lo toca', () => {
      const previo = { number: 7, title: titulo, body: 'vieja' };
      const r = correr(aviso.run!, { ...env, PREVIOS: abiertos(previo) });
      expect(r.archivo('creado')).toBeNull();
      const editado = r.archivo('editado')!;
      expect(editado).toContain('issue\nedit\n7\n--body\n');
      const body = editado.slice(editado.indexOf('--body\n') + '--body\n'.length).trimEnd();
      const igual = correr(aviso.run!, { ...env, PREVIOS: abiertos({ ...previo, body }) });
      expect(igual.codigo).toBe(0);
      expect(igual.archivo('editado')).toBeNull();
      expect(igual.archivo('creado')).toBeNull();
    });
  });
});
