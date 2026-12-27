import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';

type Paso = { name?: string; env?: Record<string, string>; run?: string; if?: string };
type Flujo = {
  on: { push?: { branches?: string[]; paths?: string[] }; workflow_dispatch?: unknown };
  jobs: Record<string, { environment?: string; steps: Paso[] }>;
};

const RAIZ = resolve(import.meta.dirname, '..');
const texto = readFileSync(join(RAIZ, '.github/workflows/funciones.yml'), 'utf8');
const flujo = load(texto) as Flujo;
const pasos = flujo.jobs.publicar!.steps;
const paso = (nombre: string) => pasos.find((p) => p.name === nombre)!;

/** Corre el guion de un paso con bash y estas variables; devuelve código, salida y lo escrito en GITHUB_OUTPUT. */
function correr(guion: string, env: Record<string, string>) {
  const salidaGh = join(mkdtempSync(join(tmpdir(), 'funciones-')), 'output');
  try {
    const salida = execFileSync('bash', ['-e', '-c', `touch "$GITHUB_OUTPUT"; ${guion}`], {
      env: { PATH: process.env.PATH ?? '', GITHUB_OUTPUT: salidaGh, ...env },
      encoding: 'utf8',
    });
    return { codigo: 0, salida, outputs: readFileSync(salidaGh, 'utf8') };
  } catch (e) {
    const err = e as { status: number; stdout: string };
    return { codigo: err.status, salida: err.stdout, outputs: '' };
  }
}

describe('publicación de las funciones de Supabase (épica 14)', () => {
  it('staging en cada cambio de funciones en main; producción solo a mano', () => {
    expect(flujo.on.push?.branches).toEqual(['main']);
    expect(flujo.on.push?.paths).toContain('supabase/functions/**');
    expect(flujo.on.push?.paths).toContain('supabase/config.toml');
    expect(flujo.on).toHaveProperty('workflow_dispatch');
    expect(flujo.jobs.publicar!.environment).toBe(
      "${{ github.event.inputs.entorno || 'staging' }}",
    );
  });

  it('fija los secretos de Cloudflare desde un archivo temporal y publica nova', () => {
    const secretos = paso('Fijar los secretos del proveedor');
    expect(secretos.env).toMatchObject({
      CF_API_TOKEN: '${{ secrets.CF_API_TOKEN }}',
      CF_ACCOUNT_ID: '${{ vars.CF_ACCOUNT_ID }}',
    });
    expect(secretos.run).toContain(
      'supabase secrets set --project-ref "$SUPABASE_PROJECT_REF" --env-file',
    );
    expect(secretos.run).toContain('umask 077');
    expect(secretos.run).not.toMatch(/IA_PROVIDER|NOVA_PROVIDER/);
    // El modelo del examen (historia 5), desde las variables del entorno y solo si está definido.
    expect(secretos.env?.EXAM_MODEL).toBe('${{ vars.EXAM_MODEL }}');
    expect(secretos.run).toContain(
      `if [ -n "$EXAM_MODEL" ]; then printf 'EXAM_MODEL=%s\\n' "$EXAM_MODEL"; fi`,
    );
    expect(paso('Publicar la función nova').run).toContain('supabase functions deploy nova');
  });

  it('publica nova también en producción, donde el flujo solo corre a mano', () => {
    expect(paso('Publicar la función nova').if).toBe("steps.credenciales.outputs.listas == 'true'");
  });

  it('publica la función examen, sin el token de Cloudflare', () => {
    const examen = paso('Publicar la función examen');
    expect(examen.run).toContain('supabase functions deploy examen');
    expect(examen.if).toBe("steps.credenciales.outputs.listas == 'true'");
    expect(examen.env?.CF_API_TOKEN).toBeUndefined();
  });

  it('publica la función resumen, sin el token de Cloudflare', () => {
    const resumen = paso('Publicar la función resumen');
    expect(resumen.run).toContain('supabase functions deploy resumen');
    expect(resumen.if).toBe("steps.credenciales.outputs.listas == 'true'");
    expect(resumen.env?.CF_API_TOKEN).toBeUndefined();
  });

  it('ningún guion interpola secretos ni variables: llegan por el entorno del paso', () => {
    expect(texto).not.toMatch(/run:[^\n]*\$\{\{/);
    for (const p of pasos) expect(p.run ?? '', p.name).not.toMatch(/\$\{\{/);
  });

  it('el token de Cloudflare solo llega a los pasos de credenciales y de secretos', () => {
    const conToken = pasos.filter((p) => p.env?.CF_API_TOKEN).map((p) => p.name);
    expect(conToken).toEqual(['Comprobar credenciales', 'Fijar los secretos del proveedor']);
  });

  describe('espera de las migraciones', () => {
    const espera = paso('Esperar las migraciones de este cambio');

    /** Con un `gh` falso: los archivos del cambio y lo que responde la corrida en cada consulta (se repite la última). */
    function esperar(archivos: string[], corridas: string[]) {
      const bin = mkdtempSync(join(tmpdir(), 'gh-'));
      writeFileSync(join(bin, 'archivos'), archivos.join('\n'));
      writeFileSync(join(bin, 'corridas'), corridas.join('\n') + '\n');
      writeFileSync(
        join(bin, 'gh'),
        `#!/bin/bash
case "$2" in
  */compare/*) cat "${bin}/archivos" ;;
  *migraciones.yml*head_sha=nuevo*)
    estado="$(head -n 1 "${bin}/corridas")"
    if [ "$(wc -l < "${bin}/corridas")" -gt 1 ]; then sed -i 1d "${bin}/corridas"; fi
    if [ "$estado" = "error" ]; then exit 1; fi
    echo "$estado" ;;
  *) exit 9 ;;
esac
`,
        { mode: 0o755 },
      );
      writeFileSync(join(bin, 'sleep'), '#!/bin/bash\n', { mode: 0o755 });
      return correr(espera.run!, {
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        GITHUB_REPOSITORY: 'a/b',
        ANTES: 'viejo',
        COMMIT: 'nuevo',
      });
    }
    const MIGRACION = 'supabase/migrations/1_a.sql';

    it('solo en un push y antes de publicar', () => {
      expect(espera.if).toBe(
        "steps.credenciales.outputs.listas == 'true' && github.event_name == 'push'",
      );
      expect(pasos.indexOf(espera)).toBeLessThan(
        pasos.indexOf(paso('Fijar los secretos del proveedor')),
      );
      expect(texto).toMatch(/^permissions:\n(?: .*\n)*? {2}actions: read$/m);
    });

    it('sin migraciones en el cambio no espera', () => {
      const r = esperar(['supabase/functions/examen/core.ts'], ['completed failure']);
      expect(r.codigo).toBe(0);
    });

    it('espera a que terminen bien, aunque la corrida aún no exista o GitHub falle una vez', () => {
      const r = esperar(
        [MIGRACION],
        ['null null', 'error', 'in_progress null', 'completed success'],
      );
      expect(r.codigo).toBe(0);
      expect(r.salida).toContain('terminaron bien');
    });

    it.each(['completed failure', 'completed cancelled'])('con «%s» no publica', (corrida) => {
      const r = esperar([MIGRACION], ['queued null', corrida]);
      expect(r.codigo).not.toBe(0);
      expect(r.salida).toContain('::error::Las migraciones de este cambio no terminaron bien');
    });

    it('si no terminan nunca, falla', () => {
      const r = esperar([MIGRACION], ['in_progress null']);
      expect(r.codigo).not.toBe(0);
      expect(r.salida).toContain('no terminaron en 10 minutos');
    });
  });

  describe('comprobación de credenciales', () => {
    const guion = paso('Comprobar credenciales').run!;
    const buenas = {
      SUPABASE_ACCESS_TOKEN: 'token',
      SUPABASE_PROJECT_REF: 'bpctazsycowgtwppzxnx',
      CF_API_TOKEN: 'cf',
      CF_ACCOUNT_ID: 'cuenta',
    };

    it('con todo sigue y fija el proveedor', () => {
      const r = correr(guion, buenas);
      expect(r.codigo).toBe(0);
      expect(r.outputs).toContain('listas=true');
      expect(r.outputs).toContain('proveedor=true');
    });

    it.each(['SUPABASE_ACCESS_TOKEN', 'SUPABASE_PROJECT_REF'])(
      'sin %s avisa y no publica, sin fallar',
      (falta) => {
        const r = correr(guion, { ...buenas, [falta]: '' });
        expect(r.codigo).toBe(0);
        expect(r.salida).toContain('::warning::');
        expect(r.outputs).toContain('listas=false');
      },
    );

    it.each(['CF_API_TOKEN', 'CF_ACCOUNT_ID'])('sin %s avisa y publica sin proveedor', (falta) => {
      const r = correr(guion, { ...buenas, [falta]: '' });
      expect(r.codigo).toBe(0);
      expect(r.salida).toContain('::warning::');
      expect(r.outputs).toContain('listas=true');
      expect(r.outputs).toContain('proveedor=false');
    });

    describe('en producción', () => {
      const produccion = { ...buenas, ENTORNO: 'production', RAMA: 'refs/heads/main' };

      it('recibe el entorno y la rama', () => {
        expect(paso('Comprobar credenciales').env).toMatchObject({
          ENTORNO: "${{ github.event.inputs.entorno || 'staging' }}",
          RAMA: '${{ github.ref }}',
        });
      });

      it('con todo y desde main, sigue', () => {
        const r = correr(guion, produccion);
        expect(r.codigo).toBe(0);
        expect(r.outputs).toContain('listas=true');
        expect(r.outputs).toContain('proveedor=true');
      });

      it.each(['SUPABASE_ACCESS_TOKEN', 'SUPABASE_PROJECT_REF', 'CF_API_TOKEN', 'CF_ACCOUNT_ID'])(
        'sin %s falla y lo nombra',
        (falta) => {
          const r = correr(guion, { ...produccion, [falta]: '' });
          expect(r.codigo).not.toBe(0);
          expect(r.salida).toContain(`::error::Faltan en el entorno production: ${falta}.`);
        },
      );

      it('desde otra rama falla', () => {
        const r = correr(guion, { ...produccion, RAMA: 'refs/heads/otra' });
        expect(r.codigo).not.toBe(0);
        expect(r.salida).toContain('solo se publican desde main');
      });
    });

    it('rechaza un identificador de proyecto con otra forma', () => {
      const r = correr(guion, { ...buenas, SUPABASE_PROJECT_REF: 'https://x.supabase.co' });
      expect(r.codigo).not.toBe(0);
      expect(r.salida).toContain('::error::SUPABASE_PROJECT_REF');
    });
  });
});

describe('la clave de Cloudflare de Nova nunca llega a la app', () => {
  function archivos(dir: string): string[] {
    return readdirSync(dir).flatMap((nombre) => {
      const ruta = join(dir, nombre);
      if (nombre === 'node_modules') return [];
      return statSync(ruta).isDirectory() ? archivos(ruta) : [ruta];
    });
  }

  it('apps/app/src no la menciona', () => {
    for (const ruta of archivos(join(RAIZ, 'apps/app/src'))) {
      expect(readFileSync(ruta, 'utf8'), ruta).not.toMatch(/CF_API_TOKEN|CF_ACCOUNT_ID/);
    }
  });

  it('el APK de versión enciende Nova solo con la variable de su entorno', () => {
    const version = readFileSync(join(RAIZ, '.github/workflows/android-version.yml'), 'utf8');
    const { jobs } = load(version) as Flujo;
    const compila = Object.values(jobs).find((t) =>
      t.steps.some((p) => p.run?.includes('cap:sync')),
    )!;
    expect(compila.environment).toBe('production');
    expect(compila.steps.find((p) => p.run?.includes('cap:sync'))!.env?.VITE_NOVA_IA).toBe(
      '${{ vars.NOVA_IA }}',
    );
  });

  it.each(['desplegar-web.yml', 'android.yml', 'android-version.yml'])(
    '%s no la pasa a la construcción',
    (nombre) => {
      const flujoApp = readFileSync(join(RAIZ, '.github/workflows', nombre), 'utf8');
      expect(flujoApp).not.toMatch(/CF_API_TOKEN|CF_ACCOUNT_ID/);
    },
  );
});
