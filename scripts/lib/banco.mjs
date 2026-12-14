// Carga del banco del examen de nivel (épica examen de nivel, historia 2; AD-47). Las preguntas reales viven en
// un archivo fuera del repositorio (nada del banco entra a git); el repositorio solo tiene el banco de juguete
// `scripts/fixtures/banco-juguete.json` para la base local y el CI.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Voz de Kokoro de la escucha del examen: la del curso (`DEFAULT_VOICE` de `packages/content`). */
export const VOZ_EXAMEN = 'af_heart';
/** Tamaño máximo de un audio de escucha (el del bucket `examen-audio`). */
export const MAX_AUDIO_BYTES = 1048576;
/** El MP3 de juguete que el modo de juguete sube bajo cada nombre (solo para la base local y el CI). */
export const AUDIO_JUGUETE = path.join(import.meta.dirname, '../fixtures/escucha-juguete.mp3');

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

/** La frase como se nombra: sin espacios sobrantes (como `audioText` del curso). */
const frase = (texto) => texto.trim().replace(/\s+/g, ' ');

/**
 * Nombre opaco del audio de una frase en `examen-audio`: sha256 de la frase, la voz y la velocidad. No deja ver la
 * frase (la URL firmada lleva el nombre) y es el mismo cada vez que se carga lo mismo.
 */
export function rutaAudio(transcript, voz = VOZ_EXAMEN) {
  return `${createHash('sha256')
    .update(`${frase(transcript)}|${voz}|normal`, 'utf8')
    .digest('hex')}.mp3`;
}

/** ¿Parece un MP3 (etiqueta ID3 o cabecera de trama MPEG)? */
export function esMp3(bytes) {
  const b = Buffer.from(bytes);
  if (b.length < 4) return false;
  return b.subarray(0, 3).toString('latin1') === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0);
}

/**
 * Genera y sube el audio de cada pregunta de escucha (una vez por frase) y devuelve el banco con el nombre de su
 * audio (`audio`) en cada una. El MP3 queda en memoria: nunca se escribe en disco. Si el nombre ya existe en el
 * bucket, ya está subido: el nombre es la huella de la frase, la voz y la velocidad (como el audio del curso), y
 * no se compara byte a byte, porque otra máquina u otra versión de Kokoro puede codificar distinto y los clientes
 * no pueden reemplazar ni borrar.
 */
export async function subirAudios({ api, banco, sintetizar, log = () => undefined }) {
  const escuchas = banco.items.filter((i) => i?.skill === 'listen');
  if (escuchas.length === 0) return banco;
  if (!sintetizar)
    throw new Error('El banco trae preguntas de escucha: falta con qué generar su audio.');
  const hechos = new Map();
  const items = [];
  for (const item of banco.items) {
    if (item?.skill !== 'listen') {
      items.push(item);
      continue;
    }
    if (typeof item.transcript !== 'string' || item.transcript.trim() === '') {
      throw new Error(`La pregunta de escucha ${item.id ?? '?'} no trae transcript.`);
    }
    const nombre = rutaAudio(item.transcript);
    if (!hechos.has(nombre)) {
      const mp3 = Buffer.from(
        await sintetizar({ text: frase(item.transcript), speed: 'normal', voice: VOZ_EXAMEN }),
      );
      if (mp3.length === 0 || mp3.length > MAX_AUDIO_BYTES || !esMp3(mp3)) {
        throw new Error(`El audio de ${item.id} no es un MP3 de hasta 1 MiB.`);
      }
      const subido = await api.uploadExamAudio(nombre, mp3);
      hechos.set(nombre, subido);
      log(`  · ${item.id}: audio ${subido}`);
    }
    items.push({ ...item, audio: nombre });
  }
  return { ...banco, items };
}

/**
 * Carga el banco con la sesión de un publicador: primero sube el audio de la escucha (con `sintetizar`, Kokoro o
 * el MP3 de juguete) y luego llama a `exam_load_bank`, que verifica que cada audio esté en el bucket. Devuelve sus
 * conteos.
 */
export async function cargarBanco({ api, banco, sintetizar, log }) {
  const conAudio = await subirAudios({ api, banco, sintetizar, log });
  return api.rpc('exam_load_bank', { p_bank: conAudio });
}

/** Sintetizador de juguete: el mismo MP3 bajo cada nombre (sin Kokoro: el CI no baja el modelo). */
export function sintetizarJuguete() {
  const mp3 = fs.readFileSync(AUDIO_JUGUETE);
  return async () => mp3;
}
