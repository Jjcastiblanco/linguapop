// Calibra la calificación con IA de la escritura y del habla del examen (épica examen de nivel, historias 5 y 6; AD-43).
//
//   pnpm examen:calibrar proponer --nivel A1 --habilidad write|speak
//       La IA (por la función `examen`) escribe 10 respuestas de referencia —buenas, regulares y malas— para las
//       tareas de esa habilidad del banco del nivel (en habla, transcripciones; no se graba nada), una por petición, y
//       las guarda en
//       ~/linguapop-banco/calibracion-<nivel>-<habilidad>.json. Luego abre en 127.0.0.1 un formulario con la lista
//       de chequeo en español; al pulsar «Guardar», las marcas quedan en ese archivo. Si se corta, retoma.
//   pnpm examen:calibrar calificar --archivo <ruta>
//       Envía las 10 respuestas con sus marcas, una por petición: la IA las califica con el modelo (`EXAM_MODEL`)
//       y la versión del prompt actuales, y la corrida se cierra. Imprime cuántas cayeron en banda (k/10) y si la
//       combinación quedó calibrada (vigente). Con < 8 de 10, se ajusta el prompt, se sube su versión y se
//       recalibra.
//
// Necesita SUPABASE_URL (https://<proyecto>.supabase.co o la local http://127.0.0.1:54321), SUPABASE_ANON_KEY y la
// sesión de una cuenta publicadora: LINGUAPOP_ACCESS_TOKEN o LINGUAPOP_EMAIL y LINGUAPOP_PASSWORD. No usa claves de
// servicio ni de Cloudflare. El archivo de calibración debe estar fuera del repositorio (salvo contra la base
// local).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rutaPermitida, urlValida } from './lib/banco.mjs';
import {
  TOTAL,
  calificar,
  proponer,
  rutaCalibracion,
  servirFormulario,
  validarNivelHabilidad,
} from './lib/calibracion.mjs';
import { exigirRol, leerOpcion } from './lib/publicar.mjs';
import { createApi } from './lib/supabase-http.mjs';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const comando = args[0];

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

const log = (linea) => console.log(linea);

try {
  if (comando !== 'proponer' && comando !== 'calificar') {
    throw new Error(
      'Uso: pnpm examen:calibrar proponer --nivel A1 --habilidad write|speak | calificar --archivo <ruta>',
    );
  }
  const url = (process.env.SUPABASE_URL ?? '').replace(/\/$/, '');
  const anonKey = process.env.SUPABASE_ANON_KEY ?? '';
  if (!urlValida(url) || !anonKey) {
    throw new Error(
      'Faltan SUPABASE_URL (https://<proyecto>.supabase.co o http://127.0.0.1:54321) y SUPABASE_ANON_KEY.',
    );
  }

  if (comando === 'proponer') {
    const nivel = leerOpcion(args, 'nivel');
    const habilidad = leerOpcion(args, 'habilidad');
    validarNivelHabilidad(nivel, habilidad);
    const ruta = rutaPermitida(rutaCalibracion(nivel, habilidad), raiz, url);
    const api = await conectar(url, anonKey);
    await exigirRol(api, ['publisher']);
    log(`Pidiendo ${TOTAL} respuestas de referencia para ${nivel} ${habilidad}…`);
    await proponer({ api, nivel, habilidad, ruta, log });
    log(`Guardadas en ${ruta}.`);
    const formulario = await servirFormulario({ ruta });
    log(
      `Abre ${formulario.url} y marca la lista de chequeo de cada respuesta; luego pulsa «Guardar».`,
    );
    await formulario.guardado;
    await formulario.cerrar();
    log(`Marcas guardadas. Ahora: pnpm examen:calibrar calificar --archivo ${ruta}`);
  } else {
    const ruta = rutaPermitida(leerOpcion(args, 'archivo'), raiz, url);
    const api = await conectar(url, anonKey);
    await exigirRol(api, ['publisher']);
    log('Calificando las respuestas con la IA…');
    const r = await calificar({ api, ruta, log });
    log(
      `${r.aciertos}/${r.total} en la banda de la lista o la vecina (${r.modelo}, prompt ${r.version}).`,
    );
    log(`Vigente: ${r.vigente ? 'sí' : 'no'}.`);
    if (!r.vigente) {
      log('Con menos de 8 de 10: ajusta el prompt, sube su versión y vuelve a calibrar.');
      process.exitCode = 2;
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
