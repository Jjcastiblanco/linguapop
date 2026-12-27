// Publica contenido (épica 13, 13.6): valida, genera el audio que falta, lo sube, guarda un borrador y,
// con la cuenta de un publicador, lo publica como versión nueva sin liberar la app.
//
//   pnpm contenido copiar <carpeta>            copia la semilla para editarla sin tocar el repositorio
//   pnpm contenido validar [--dir <carpeta>]   valida y cuenta el audio por generar (sin red)
//   pnpm contenido borrador [--dir <carpeta>]  genera y sube el audio y guarda el borrador (autor o publicador)
//   pnpm contenido revisar                     vuelve a validar el borrador y dice qué cambia (autor o publicador)
//   pnpm contenido publicar --version <n> --revision <huella> --confirmar
//                                              publica el borrador revisado (solo publicador); `revisar` imprime la huella
//
// Con `--nivel A1|A2` (validar, borrador, revisar, publicar) trabaja con el paquete de ese nivel
// (`schema_version` 2, tabla content_pack) en lugar del curso de la versión 1. Por ahora la fuente
// son los paquetes de prueba (A1, A2) y no admite `--dir`.
//
// Sin `--dir` usa la semilla del repositorio. Necesita SUPABASE_URL y SUPABASE_ANON_KEY y la sesión de
// una cuenta con rol: LINGUAPOP_ACCESS_TOKEN (la sesión de la app; el acceso con contraseña no sirve
// donde el captcha está activo) o LINGUAPOP_EMAIL y LINGUAPOP_PASSWORD. Nunca usa claves de servicio.
// Si el nivel trae videos, `revisar` y `publicar` piden también YOUTUBE_API_KEY.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTestLevelPacks } from '../packages/content/src/level-pack.ts';
import { cargarFuente, copiarSemilla } from './lib/fuente.mjs';
import {
  ContenidoInvalido,
  comandoPublicar,
  crearBorrador,
  crearBorradorNivel,
  esNivel,
  leerOpcion,
  preparar,
  prepararNivel,
  publicar,
  publicarNivel,
  revisar,
  revisarNivel,
} from './lib/publicar.mjs';
import { createApi } from './lib/supabase-http.mjs';
import { crearConsulta } from './lib/videos.mjs';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const semilla = path.join(raiz, 'packages/content/seed');
const SCHEMA_VERSION = 1;

const [comando, ...resto] = process.argv.slice(2);
const opcion = (nombre) => leerOpcion(resto, nombre);
const dir = path.resolve(opcion('dir') ?? semilla);
const bundledKeys = new Set(
  JSON.parse(fs.readFileSync(path.join(raiz, 'apps/app/public/audio/manifest.json'), 'utf8')).keys,
);
const log = (m) => console.log(m);
const consultarVideos = crearConsulta(process.env.YOUTUBE_API_KEY);
const BASE_DE_EJEMPLO = 'https://proyecto.supabase.co/storage/v1/object/public/audio/';
const LINEAS_DE_AYUDA = 14;

/**
 * El nivel pedido con `--nivel` (o null sin la opción). La fuente de un nivel son los paquetes de
 * prueba: un nivel sin paquete de prueba, o `--dir` junto con `--nivel`, es un error.
 */
function nivelPedido() {
  if (!resto.includes('--nivel')) return null;
  const nivel = opcion('nivel');
  const pruebas = buildTestLevelPacks();
  const disponibles = pruebas.map((p) => p.level).join(', ');
  if (!nivel || !esNivel(nivel)) {
    throw new Error(`Indica un nivel válido con --nivel (con paquete hoy: ${disponibles}).`);
  }
  if (opcion('dir') !== undefined) {
    throw new Error(
      '--dir no se puede usar con --nivel: los paquetes por nivel aún no se leen de una carpeta.',
    );
  }
  const pack = pruebas.find((p) => p.level === nivel);
  if (!pack)
    throw new Error(`No hay paquete de prueba para ${nivel}; hoy solo hay ${disponibles}.`);
  return { nivel, pack, pruebas };
}

function lista(titulo, lineas) {
  console.log(
    lineas.length ? `${titulo}\n${lineas.map((l) => `  · ${l}`).join('\n')}` : `${titulo} ninguno`,
  );
}

async function conectar() {
  const url = process.env.SUPABASE_URL ?? '';
  const anonKey = process.env.SUPABASE_ANON_KEY ?? '';
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url) || !anonKey) {
    throw new Error('Faltan SUPABASE_URL (https://<proyecto>.supabase.co) y SUPABASE_ANON_KEY.');
  }
  const token = process.env.LINGUAPOP_ACCESS_TOKEN;
  const anonimo = createApi({ url, anonKey });
  if (token) return createApi({ url, anonKey, token });
  const { LINGUAPOP_EMAIL: email, LINGUAPOP_PASSWORD: clave } = process.env;
  if (!email || !clave) {
    throw new Error(
      'Falta la sesión: LINGUAPOP_ACCESS_TOKEN o LINGUAPOP_EMAIL y LINGUAPOP_PASSWORD.',
    );
  }
  return anonimo.signIn(email, clave);
}

try {
  switch (comando) {
    case 'copiar': {
      const destino = path.resolve(resto[0] ?? '');
      if (!resto[0]) throw new Error('Indica la carpeta de destino.');
      copiarSemilla(semilla, destino);
      console.log(`Semilla copiada a ${destino}. Edítala y usa --dir ${destino}.`);
      break;
    }
    case 'validar': {
      const pedido = nivelPedido();
      if (pedido) {
        // Sin red no se sabe qué está publicado: los niveles inferiores son los paquetes de prueba.
        const listo = prepararNivel({
          pack: pedido.pack,
          lowerPacks: pedido.pruebas.filter((p) => p !== pedido.pack),
          bundledKeys,
          baseUrl: BASE_DE_EJEMPLO,
        });
        if (listo.problems.length > 0) throw new ContenidoInvalido(listo.problems);
        console.log(
          `Paquete ${pedido.nivel} válido (contra los paquetes de prueba inferiores). Audio: ${listo.plan.bundled.length} empaquetados, ${listo.plan.remote.length} remotos y ${listo.planGb.remote.length} británicos (por generar o ya subidos).`,
        );
        break;
      }
      const listo = preparar({
        fuente: cargarFuente(dir),
        bundledKeys,
        baseUrl: BASE_DE_EJEMPLO,
      });
      if (listo.problems.length > 0) throw new ContenidoInvalido(listo.problems);
      console.log(
        `Contenido válido. Audio: ${listo.plan.bundled.length} empaquetados, ${listo.plan.remote.length} remotos y ${listo.planGb.remote.length} británicos (por generar o ya subidos).`,
      );
      break;
    }
    case 'borrador': {
      const pedido = nivelPedido();
      const api = await conectar();
      const { loadSynthesizer } = await import('./lib/kokoro.mjs');
      let sintetizar;
      const generar = async (texto) => (sintetizar ??= await loadSynthesizer())(texto);
      const resultado = pedido
        ? await crearBorradorNivel({
            api,
            nivel: pedido.nivel,
            pack: pedido.pack,
            bundledKeys,
            log,
            generar,
          })
        : await crearBorrador({
            api,
            fuente: cargarFuente(dir),
            bundledKeys,
            schemaVersion: SCHEMA_VERSION,
            log,
            generar,
          });
      console.log(
        `Borrador${pedido ? ` de ${pedido.nivel}` : ''} guardado: versión ${resultado.version}.`,
      );
      lista('Cambios respecto de lo publicado:', resultado.changes);
      console.log(`Siguiente: pnpm contenido revisar${pedido ? ` --nivel ${pedido.nivel}` : ''}`);
      break;
    }
    case 'revisar': {
      const pedido = nivelPedido();
      const api = await conectar();
      const revision = pedido
        ? await revisarNivel({ api, nivel: pedido.nivel, bundledKeys, consultarVideos })
        : await revisar({ api, bundledKeys, schemaVersion: SCHEMA_VERSION });
      if (!revision) {
        console.log(`No hay un borrador abierto${pedido ? ` de ${pedido.nivel}` : ''}.`);
        break;
      }
      console.log(
        `Borrador${pedido ? ` de ${pedido.nivel}` : ''} versión ${revision.version} (guardado ${revision.updatedAt}).`,
      );
      lista('Cambios respecto de lo publicado:', revision.changes);
      if (revision.problems.length > 0) throw new ContenidoInvalido(revision.problems);
      console.log(
        `Válido. Para publicarlo (la huella es la fecha de guardado):\n  ${comandoPublicar(revision)}`,
      );
      break;
    }
    case 'publicar': {
      const pedido = nivelPedido();
      const comun = {
        api: await conectar(),
        bundledKeys,
        confirmar: resto.includes('--confirmar'),
        version: opcion('version') === undefined ? undefined : Number(opcion('version')),
        revision: opcion('revision'),
      };
      const resultado = pedido
        ? await publicarNivel({ ...comun, nivel: pedido.nivel, consultarVideos })
        : await publicar({ ...comun, schemaVersion: SCHEMA_VERSION });
      lista('Cambios respecto de lo publicado:', resultado.changes);
      console.log(
        resultado.publicado
          ? pedido
            ? `Publicado ${pedido.nivel}: versión ${resultado.version}.`
            : `Publicado: versión ${resultado.version}. Las apps la verán en su siguiente apertura.`
          : `Sin publicar. Para hacerlo:\n  ${comandoPublicar(resultado)}`,
      );
      break;
    }
    default:
      console.log(
        fs
          .readFileSync(fileURLToPath(import.meta.url), 'utf8')
          .split('\n')
          .slice(0, LINEAS_DE_AYUDA)
          .join('\n'),
      );
      process.exitCode = comando ? 2 : 0;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
