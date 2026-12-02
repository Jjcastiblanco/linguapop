import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';

type Paso = { name?: string; env?: Record<string, string>; run?: string; if?: string };
type Flujo = {
  on: Record<string, unknown>;
  jobs: Record<string, { environment?: string; steps: Paso[] }>;
};

const texto = readFileSync(resolve(process.cwd(), '.github/workflows/migraciones.yml'), 'utf8');
const flujo = load(texto) as Flujo;
const pasos = flujo.jobs.aplicar!.steps;
const paso = (nombre: string) => pasos.find((p) => p.name === nombre)!;

/** Corre el guion de un paso con bash y estas variables; devuelve código y salida. */
function correr(guion: string, env: Record<string, string>) {
  try {
    const salida = execFileSync('bash', ['-e', '-c', guion], {
      env: { PATH: process.env.PATH ?? '', GITHUB_OUTPUT: '/dev/null', ...env },
      encoding: 'utf8',
    });
    return { codigo: 0, salida };
  } catch (e) {
    const err = e as { status: number; stdout: string };
    return { codigo: err.status, salida: err.stdout };
  }
}

describe('migraciones sin token de cuenta', () => {
  it('ningún paso usa SUPABASE_ACCESS_TOKEN ni `supabase link`', () => {
    expect(texto).not.toContain('SUPABASE_ACCESS_TOKEN');
    expect(texto).not.toMatch(/supabase link/);
    expect(texto).not.toMatch(/--linked/);
  });

  it('aplica con --db-url por el session pooler (puerto 5432), con la contraseña codificada y oculta', () => {
    const aplicar = paso('Aplicar las migraciones');
    expect(aplicar.if).toBe("steps.credenciales.outputs.listas == 'true'");
    expect(aplicar.env).toEqual({
      SUPABASE_DB_PASSWORD: '${{ secrets.SUPABASE_DB_PASSWORD }}',
      SUPABASE_PROJECT_REF: '${{ vars.SUPABASE_PROJECT_REF }}',
      SUPABASE_POOLER_HOST: '${{ vars.SUPABASE_POOLER_HOST }}',
    });
    expect(aplicar.run).toContain('encodeURIComponent');
    expect(aplicar.run).toContain('::add-mask::$clave');
    expect(aplicar.run).toContain(
      'pnpm supabase db push --db-url "postgresql://postgres.$SUPABASE_PROJECT_REF:$clave@$SUPABASE_POOLER_HOST:5432/postgres"',
    );
    // La máscara va antes de que la clave codificada pueda salir en el log.
    expect(aplicar.run!.indexOf('add-mask')).toBeLessThan(aplicar.run!.indexOf('db push'));
  });

  it('solo los pasos de credenciales y de aplicar reciben la contraseña', () => {
    const conClave = pasos.filter((p) => p.env?.SUPABASE_DB_PASSWORD).map((p) => p.name);
    expect(conClave).toEqual(['Comprobar credenciales de Supabase', 'Aplicar las migraciones']);
  });

  it('staging en cada cambio de migraciones en main; producción solo a mano', () => {
    expect(flujo.on).toHaveProperty('push');
    expect(flujo.on).toHaveProperty('workflow_dispatch');
    expect(flujo.jobs.aplicar!.environment).toBe("${{ github.event.inputs.entorno || 'staging' }}");
  });

  describe('comprobación de credenciales', () => {
    const guion = paso('Comprobar credenciales de Supabase').run!;
    const buenas = {
      SUPABASE_DB_PASSWORD: 'secreto',
      SUPABASE_PROJECT_REF: 'bpctazsycowgtwppzxnx',
      SUPABASE_POOLER_HOST: 'aws-1-us-east-2.pooler.supabase.com',
    };

    it('con todo bien sigue', () => {
      expect(correr(guion, buenas).codigo).toBe(0);
    });

    it.each(['SUPABASE_DB_PASSWORD', 'SUPABASE_PROJECT_REF', 'SUPABASE_POOLER_HOST'])(
      'si falta %s avisa y no aplica, sin fallar',
      (falta) => {
        const r = correr(guion, { ...buenas, [falta]: '' });
        expect(r.codigo).toBe(0);
        expect(r.salida).toContain('::warning::');
      },
    );

    it.each([
      'postgres.bpctazsycowgtwppzxnx@aws-1-us-east-2.pooler.supabase.com',
      'aws-1-us-east-2.pooler.supabase.com:5432',
      'db.bpctazsycowgtwppzxnx.supabase.co',
      'https://aws-1-us-east-2.pooler.supabase.com',
    ])('rechaza un host que no es solo el del pooler: %s', (host) => {
      const r = correr(guion, { ...buenas, SUPABASE_POOLER_HOST: host });
      expect(r.codigo).not.toBe(0);
      expect(r.salida).toContain('::error::SUPABASE_POOLER_HOST');
    });

    it('rechaza un identificador de proyecto con otra forma', () => {
      const r = correr(guion, { ...buenas, SUPABASE_PROJECT_REF: 'https://x.supabase.co' });
      expect(r.codigo).not.toBe(0);
      expect(r.salida).toContain('::error::SUPABASE_PROJECT_REF');
    });
  });
});
