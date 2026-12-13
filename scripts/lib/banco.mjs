// Carga del banco del examen de nivel (épica examen de nivel, historia 2; AD-47). Las preguntas reales viven en
// un archivo fuera del repositorio (nada del banco entra a git); el repositorio solo tiene el banco de juguete
// `scripts/fixtures/banco-juguete.json` para la base local y el CI.
import fs from 'node:fs';
import path from 'node:path';

/** ¿Es la base local de `supabase start`? */
export function esLocal(url) {
  return /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(url ?? '');
}

/** ¿Es una URL de Supabase válida para cargar (un proyecto alojado o la base local)? */
export function urlValida(url) {
  return /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url ?? '') || esLocal(url);
}

/** Ruta real (resuelve enlaces) aunque el archivo aún no exista. */
function real(ruta) {
  try {
    return fs.realpathSync(ruta);
  } catch {
    return path.resolve(ruta);
  }
}

/** ¿Está `ruta` dentro de `raiz`? */
export function dentroDe(ruta, raiz) {
  const relativa = path.relative(real(raiz), real(ruta));
  return relativa === '' || (!relativa.startsWith('..') && !path.isAbsolute(relativa));
}

/**
 * La ruta del banco, si se puede leer: fuera del repositorio siempre; dentro (el banco de juguete) solo contra la
 * base local, para que nada del repositorio llegue a staging o producción.
 */
export function rutaPermitida(ruta, raiz, url) {
  if (!ruta) throw new Error('Indica el archivo del banco con --archivo <ruta>.');
  const absoluta = path.resolve(ruta);
  if (dentroDe(absoluta, raiz) && !esLocal(url)) {
    throw new Error(
      'El banco de staging o producción se lee de un archivo fuera del repositorio; dentro solo está el banco de juguete, para la base local.',
    );
  }
  return absoluta;
}

/** Lee el banco y comprueba su forma general; las reglas finas las verifica `exam_load_bank` en la base. */
export function leerBanco(ruta) {
  let banco;
  try {
    banco = JSON.parse(fs.readFileSync(ruta, 'utf8'));
  } catch (error) {
    throw new Error(`No se pudo leer ${ruta}: ${error instanceof Error ? error.message : error}`);
  }
  if (!banco || !Array.isArray(banco.items) || banco.items.length === 0) {
    throw new Error('El banco debe ser { "items": [ … ] } con al menos una pregunta.');
  }
  return { items: banco.items };
}

/** Carga el banco con la sesión de un publicador; devuelve los conteos de `exam_load_bank`. */
export async function cargarBanco({ api, banco }) {
  return api.rpc('exam_load_bank', { p_bank: banco });
}
