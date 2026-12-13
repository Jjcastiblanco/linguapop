import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';

type Paso = { name?: string; id?: string; env?: Record<string, string>; run?: string; if?: string };
type Flujo = {
  on: { schedule?: { cron: string }[]; workflow_dispatch?: unknown };
  permissions: Record<string, string>;
  jobs: Record<
    string,
    {
      environment?: string;
      strategy?: { matrix?: { include?: { entorno: string; nombre: string }[] } };
      steps: Paso[];
    }
  >;
};

const RAIZ = resolve(import.meta.dirname, '..');
const texto = readFileSync(join(RAIZ, '.github/workflows/aviso-presupuesto.yml'), 'utf8');
const flujo = load(texto) as Flujo;
const trabajo = flujo.jobs.revisar!;
const pasos = trabajo.steps;
const paso = (nombre: string) => pasos.find((p) => p.name === nombre)!;

/** Una carpeta con `psql` y `gh` falsos: `psql` imprime `$ESTADO`; `gh` lista `$PREVIOS` y anota lo que crea. */
function herramientas() {
  const dir = mkdtempSync(join(tmpdir(), 'aviso-'));
  const bin = join(dir, 'bin');
  execFileSync('mkdir', ['-p', bin]);
  const escribir = (nombre: string, guion: string) => {
    writeFileSync(join(bin, nombre), `#!/usr/bin/env bash\n${guion}\n`);
    chmodSync(join(bin, nombre), 0o755);
  };
  escribir('psql', 'echo "$@" > "$DIR/psql-args"; printf "%s\\n" "$ESTADO"');
  escribir(
    'gh',
    [
      'if [ "$1 $2" = "issue list" ]; then printf "%s\\n" "$@" > "$DIR/listado"; printf "%s\\n" "$PREVIOS"; exit 0; fi',
      'if [ "$1 $2" = "issue create" ]; then printf "%s\\n" "$@" > "$DIR/creado"; exit 0; fi',
      'exit 1',
    ].join('\n'),
  );
  return { dir, bin };
}

/** Corre el guion de un paso con bash y estas variables; devuelve código, salida y GITHUB_OUTPUT. */
function correr(guion: string, env: Record<string, string>, bin?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'aviso-salida-'));
  const salidaGh = join(dir, 'output');
  try {
    const salida = execFileSync('bash', ['-e', '-c', `touch "$GITHUB_OUTPUT"; ${guion}`], {
      env: {
        PATH: `${bin ? `${bin}:` : ''}${process.env.PATH ?? ''}`,
        GITHUB_OUTPUT: salidaGh,
        GITHUB_STEP_SUMMARY: join(dir, 'resumen'),
        ...env,
      },
      encoding: 'utf8',
    });
    return { codigo: 0, salida, outputs: readFileSync(salidaGh, 'utf8') };
  } catch (e) {
    const err = e as { status: number; stdout: string };
    return { codigo: err.status, salida: err.stdout, outputs: '' };
  }
}

describe('aviso del presupuesto de IA (historia 4 del examen)', () => {
  it('corre cada hora y a mano, con permiso para abrir issues', () => {
    expect(flujo.on.schedule).toEqual([{ cron: '13 * * * *' }]);
    expect(flujo.on).toHaveProperty('workflow_dispatch');
    expect(flujo.permissions).toEqual({ contents: 'read', issues: 'write' });
  });

  it('revisa staging y producción por el entorno sin revisores', () => {
    expect(trabajo.environment).toBe('${{ matrix.entorno }}');
    expect(trabajo.strategy?.matrix?.include).toEqual([
      { entorno: 'staging', nombre: 'staging' },
      { entorno: 'respaldo-produccion', nombre: 'produccion' },
    ]);
    // `production` pide aprobación: detendría el flujo cada hora.
    expect(texto).not.toMatch(/entorno: production\b/);
  });

  it('sin secretos nuevos: la contraseña de la base y el token del workflow', () => {
    const secretos = [...texto.matchAll(/secrets\.(\w+)/g)].map((m) => m[1]);
    expect(new Set(secretos)).toEqual(new Set(['SUPABASE_DB_PASSWORD']));
    expect(paso('Abrir el aviso').env?.GH_TOKEN).toBe('${{ github.token }}');
    const conClave = pasos.filter((p) => p.env?.SUPABASE_DB_PASSWORD).map((p) => p.name);
    expect(conClave).toEqual(['Comprobar credenciales de Supabase', 'Leer el uso del día']);
  });

  it('ningún guion interpola secretos ni variables: llegan por el entorno del paso', () => {
    for (const p of pasos) expect(p.run ?? '', p.name).not.toMatch(/\$\{\{/);
  });

  describe('credenciales', () => {
    const guion = paso('Comprobar credenciales de Supabase').run!;
    const buenas = {
      SUPABASE_DB_PASSWORD: 'clave',
      SUPABASE_PROJECT_REF: 'bpctazsycowgtwppzxnx',
      SUPABASE_POOLER_HOST: 'aws-1-us-east-1.pooler.supabase.com',
    };

    it('con todo sigue', () => {
      expect(correr(guion, buenas).outputs).toContain('listas=true');
    });

    it.each(Object.keys(buenas))('sin %s avisa y no revisa, sin fallar', (falta) => {
      const r = correr(guion, { ...buenas, [falta]: '' });
      expect(r.codigo).toBe(0);
      expect(r.salida).toContain('::warning::');
      expect(r.outputs).toContain('listas=false');
    });

    it('rechaza un host que no es el del pooler', () => {
      const r = correr(guion, { ...buenas, SUPABASE_POOLER_HOST: 'db.x.supabase.co' });
      expect(r.codigo).not.toBe(0);
    });
  });

  describe('lectura del uso', () => {
    const lectura = paso('Leer el uso del día');
    const env = {
      SUPABASE_DB_PASSWORD: 'cl@ve/#',
      SUPABASE_PROJECT_REF: 'bpctazsycowgtwppzxnx',
      SUPABASE_POOLER_HOST: 'aws-1-us-east-1.pooler.supabase.com',
      ENTORNO: 'staging',
    };

    it('solo con credenciales', () => {
      expect(lectura.if).toBe("steps.credenciales.outputs.listas == 'true'");
    });

    it('lee ai_budget_status por el pooler con la clave codificada y oculta', () => {
      const { dir, bin } = herramientas();
      const r = correr(
        lectura.run!,
        {
          ...env,
          DIR: dir,
          ESTADO:
            '{"day": "2026-12-13", "budget": 9000, "total": 7300, "percent": 81, "alert_percent": 80, "alert": true}',
        },
        bin,
      );
      expect(r.codigo).toBe(0);
      expect(r.salida).toContain('::add-mask::cl%40ve%2F%23');
      expect(readFileSync(join(dir, 'psql-args'), 'utf8')).toContain(
        'postgresql://postgres.bpctazsycowgtwppzxnx:cl%40ve%2F%23@aws-1-us-east-1.pooler.supabase.com:5432/postgres',
      );
      expect(readFileSync(join(dir, 'psql-args'), 'utf8')).toContain(
        'select public.ai_budget_status()',
      );
      expect(r.outputs).toContain('alerta=true');
      expect(r.outputs).toContain('dia=2026-12-13');
      expect(r.outputs).toContain('porcentaje=81');
      expect(lectura.run!.indexOf('add-mask')).toBeLessThan(lectura.run!.indexOf('psql'));
    });

    it('por debajo del umbral no avisa', () => {
      const { dir, bin } = herramientas();
      const r = correr(
        lectura.run!,
        { ...env, DIR: dir, ESTADO: '{"day": "2026-12-13", "alert": false}' },
        bin,
      );
      expect(r.outputs).toContain('alerta=false');
    });

    it('una respuesta rara falla', () => {
      const { dir, bin } = herramientas();
      const r = correr(lectura.run!, { ...env, DIR: dir, ESTADO: '{}' }, bin);
      expect(r.codigo).not.toBe(0);
    });
  });

  describe('el issue', () => {
    const abrir = paso('Abrir el aviso');
    const env = {
      ENTORNO: 'produccion',
      DIA: '2026-12-13',
      TOTAL: '7300',
      PRESUPUESTO: '9000',
      PORCENTAJE: '81',
      UMBRAL: '80',
    };
    const titulo = 'Presupuesto de IA: aviso de produccion el 2026-12-13 (UTC)';

    it('solo con la alerta', () => {
      expect(abrir.if).toBe("steps.uso.outputs.alerta == 'true'");
    });

    it('abre uno que nombra el entorno y el día', () => {
      const { dir, bin } = herramientas();
      const r = correr(abrir.run!, { ...env, DIR: dir, PREVIOS: 'Otro issue' }, bin);
      expect(r.codigo).toBe(0);
      const creado = readFileSync(join(dir, 'creado'), 'utf8');
      expect(creado).toContain(titulo);
      expect(creado).toContain('El aviso salta al 80 %');
      expect(readFileSync(join(dir, 'listado'), 'utf8')).toMatch(/--state\nall/);
      expect(creado).toContain('7300 de 9000 neuronas');
    });

    it('con uno del mismo día y entorno, abierto o cerrado, no abre otro', () => {
      const { dir, bin } = herramientas();
      const r = correr(abrir.run!, { ...env, DIR: dir, PREVIOS: `Otro\n${titulo}` }, bin);
      expect(r.codigo).toBe(0);
      expect(r.salida).toContain('Ya hay un aviso de hoy');
      expect(() => readFileSync(join(dir, 'creado'), 'utf8')).toThrow();
    });

    it('cambiar el umbral no cambia el título: no abre un segundo aviso el mismo día', () => {
      const { dir, bin } = herramientas();
      const r = correr(abrir.run!, { ...env, UMBRAL: '1', DIR: dir, PREVIOS: titulo }, bin);
      expect(r.salida).toContain('Ya hay un aviso de hoy');
      expect(() => readFileSync(join(dir, 'creado'), 'utf8')).toThrow();
    });

    it('el de otro entorno o de otro día no cuenta', () => {
      const { dir, bin } = herramientas();
      correr(
        abrir.run!,
        {
          ...env,
          DIR: dir,
          PREVIOS: titulo.replace('produccion', 'staging') + '\n' + titulo.replace('13', '12'),
        },
        bin,
      );
      expect(readFileSync(join(dir, 'creado'), 'utf8')).toContain(titulo);
    });
  });
});
