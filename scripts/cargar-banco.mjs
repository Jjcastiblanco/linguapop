// Carga el banco del examen de nivel (épica examen de nivel, historia 2; AD-47).
//
//   pnpm examen:cargar --archivo <ruta>
//
// El archivo es { "items": [{ id, version, level, skill, kind, passage?, question, options: [{ id, text }],
// answer }] } (las tareas de escritura, `skill: "write"`, van sin `options` ni `answer`) y debe estar fuera del
// repositorio; el banco de juguete del repositorio
// (scripts/fixtures/banco-juguete.json) solo se carga en la base local. La base solo inserta versiones nuevas y,
// en la misma transacción, revierte todo si examen y simulacro se cruzan o si a un nivel le faltan preguntas
// (al menos 3 veces lo que pide un intento).
//
// Necesita SUPABASE_URL (https://<proyecto>.supabase.co o la local http://127.0.0.1:54321), SUPABASE_ANON_KEY y la
// sesión de una cuenta publicadora: LINGUAPOP_ACCESS_TOKEN o LINGUAPOP_EMAIL y LINGUAPOP_PASSWORD. Nunca usa
// claves de servicio.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cargarBanco, leerBanco, rutaPermitida, urlValida } from './lib/banco.mjs';
import { createApi } from './lib/supabase-http.mjs';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const i = args.indexOf('--archivo');
const archivo = i < 0 || args[i + 1]?.startsWith('--') ? undefined : args[i + 1];

async function conectar(url, anonKey) {
  const token = process.env.LINGUAPOP_ACCESS_TOKEN;
  if (token) return createApi({ url, anonKey, token });
  const { LINGUAPOP_EMAIL: email, LINGUAPOP_PASSWORD: clave } = process.env;
  if (!email || !clave) {
    throw new Error(
      'Falta la sesión: LINGUAPOP_ACCESS_TOKEN o LINGUAPOP_EMAIL y LINGUAPOP_PASSWORD.',
    );
  }
  return createApi({ url, anonKey }).signIn(email, clave);
}

try {
  const url = (process.env.SUPABASE_URL ?? '').replace(/\/$/, '');
  const anonKey = process.env.SUPABASE_ANON_KEY ?? '';
  if (!urlValida(url) || !anonKey) {
    throw new Error(
      'Faltan SUPABASE_URL (https://<proyecto>.supabase.co o http://127.0.0.1:54321) y SUPABASE_ANON_KEY.',
    );
  }
  const ruta = rutaPermitida(archivo, raiz, url);
  const banco = leerBanco(ruta);
  const api = await conectar(url, anonKey);
  const r = await cargarBanco({ api, banco });
  console.log(`Banco cargado: ${r.nuevas} preguntas nuevas, ${r.sin_cambios} ya estaban.`);
  for (const [clave, n] of Object.entries(r.por_nivel ?? {})) console.log(`  · ${clave}: ${n}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
