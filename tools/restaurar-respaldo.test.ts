import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const guion = resolve(process.cwd(), 'scripts/restaurar-respaldo.sh');
const texto = readFileSync(guion, 'utf8');

const base = mkdtempSync(join(tmpdir(), 'restaurar-prueba-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** Un PATH con solo las herramientas indicadas (enlaces a las del sistema) y, si se pide, falsos. */
function caminoCon(nombre: string, herramientas: string[], falsos: Record<string, string> = {}) {
  const dir = join(base, nombre);
  mkdirSync(dir);
  for (const h of herramientas) {
    const real = execFileSync('bash', ['-c', `command -v ${h}`], { encoding: 'utf8' }).trim();
    symlinkSync(real, join(dir, h));
  }
  for (const [h, cuerpo] of Object.entries(falsos)) {
    writeFileSync(join(dir, h), `#!/bin/sh\n${cuerpo}\n`);
    chmodSync(join(dir, h), 0o755);
  }
  return dir;
}

const basicas = ['bash', 'dirname', 'mktemp', 'rm', 'cat', 'sed'];
const llave = join(base, 'llave.txt');
writeFileSync(llave, 'AGE-SECRET-KEY-FALSA\n');
const temporales = join(base, 'tmp');
mkdirSync(temporales);

/** Corre el guion con este PATH; devuelve código y mensajes. */
function correr(path: string, args: string[]) {
  try {
    const salida = execFileSync(guion, args, {
      env: { PATH: path, HOME: join(base, 'casa'), TMPDIR: temporales },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { codigo: 0, salida };
  } catch (e) {
    const err = e as { status: number; stdout: string; stderr: string };
    return { codigo: err.status, salida: err.stdout + err.stderr };
  }
}

describe('restaurar-respaldo.sh: falta algo', () => {
  it('sin docker sale con error y no descifra', () => {
    const r = correr(caminoCon('sin-docker', basicas), ['--llave', llave]);
    expect(r.codigo).not.toBe(0);
    expect(r.salida).toContain('no se encuentra docker');
  });

  it('con Docker parado sale con error', () => {
    const r = correr(caminoCon('docker-parado', basicas, { docker: 'exit 1' }), ['--llave', llave]);
    expect(r.codigo).not.toBe(0);
    expect(r.salida).toContain('Docker no está en marcha');
  });

  it('sin age sale con error', () => {
    const r = correr(caminoCon('sin-age', basicas, { docker: 'exit 0' }), ['--llave', llave]);
    expect(r.codigo).not.toBe(0);
    expect(r.salida).toContain('no se encuentra age');
  });

  const conTodo = caminoCon('con-todo', basicas, { docker: 'exit 0', age: 'exit 0', gh: 'exit 0' });

  it('con una llave inexistente sale con error', () => {
    const r = correr(conTodo, ['--llave', join(base, 'no-existe.txt')]);
    expect(r.codigo).not.toBe(0);
    expect(r.salida).toContain('no existe la llave privada');
  });

  it('por defecto busca la llave en ~/llaves-linguapop/respaldo-age.txt', () => {
    const r = correr(conTodo, []);
    expect(r.codigo).not.toBe(0);
    expect(r.salida).toContain('llaves-linguapop/respaldo-age.txt');
  });

  it('con un archivo inexistente sale con error', () => {
    const r = correr(conTodo, ['--archivo', join(base, 'no-existe.tar.gz.age'), '--llave', llave]);
    expect(r.codigo).not.toBe(0);
    expect(r.salida).toContain('no existe el archivo');
  });

  it('rechaza opciones desconocidas', () => {
    const r = correr(conTodo, ['--produccion']);
    expect(r.codigo).not.toBe(0);
    expect(r.salida).toContain('opción desconocida');
  });
});

describe('restaurar-respaldo.sh: guardas', () => {
  it('es ejecutable y estricto', () => {
    expect(statSync(guion).mode & 0o111).not.toBe(0);
    expect(texto).toContain('set -euo pipefail');
  });

  it('borra el temporal al salir, también si falla', () => {
    expect(texto).toMatch(/tmp="\$\(mktemp -d\)"/);
    expect(texto).toContain(`trap 'rm -rf "$tmp"' EXIT`);
  });

  it('restaura en una transacción, parando al primer error y con session_replication_role', () => {
    expect(texto).toContain('ON_ERROR_STOP=1');
    expect(texto).toContain('--single-transaction');
    expect(texto).toContain('SET session_replication_role = replica;');
  });

  it('de un error de psql solo imprime las líneas ERROR:', () => {
    expect(texto).toContain(`grep 'ERROR:' "$tmp/errores"`);
  });

  it('restaura en la instancia linguapop-restauracion, nunca en la de desarrollo', () => {
    expect(texto).toContain('proyecto="linguapop-restauracion"');
    expect(texto).toContain('contenedor="supabase_db_$proyecto"');
    expect(texto).not.toContain('supabase_db_linguapop');
    expect(texto).not.toMatch(/project_id = "linguapop"/);
    expect(texto).not.toMatch(/--db-url|--linked|supabase db (push|reset)/);
  });
});
