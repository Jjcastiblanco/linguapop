// Informe de un video de YouTube antes de proponerlo: qué dice YouTube de él, qué parte de su
// transcripción es de su nivel y qué parte ya se enseñó hasta una lección. Solo lee; no guarda nada.
//
//   YOUTUBE_API_KEY=… pnpm video:informe --nivel A1 --leccion u-comida-l2 --video <id> \
//     --transcripcion <archivo.txt> --lista <palabras.csv> --nombres "Anna,Pete"
//
// La transcripción se consigue a mano o en el sitio de quien publica el video, y se guarda fuera del
// repositorio. En --nombres van los nombres propios, que no cuentan como vocabulario. En --lista, la CEFR-J
// Wordlist (Tono Laboratory, TUFS), que se descarga de https://github.com/openlanguageprofiles/olp-en-cefrj y
// tampoco va en el repositorio. Sin clave, sin transcripción o sin lista, el informe sale sin esa parte y lo dice.
import fs from 'node:fs';
import { buildTestLevelPacks } from '../packages/content/src/level-pack.ts';
import { VIDEO_MAX_SECONDS } from '../packages/content/src/video.ts';
import { esNivel, leerOpcion } from './lib/publicar.mjs';
import { crearConsulta, leerLista, motivosDeVideo, nivelDe, vocabularioDe } from './lib/videos.mjs';

/** Meta de palabras del nivel en A1 y A2. */
const META = 90;

try {
  const opcion = (nombre) => leerOpcion(process.argv.slice(2), nombre);
  const [nivel, leccion, video, archivo, listado, propios] = [
    'nivel',
    'leccion',
    'video',
    'transcripcion',
    'lista',
    'nombres',
  ].map(opcion);
  if (!esNivel(nivel)) throw new Error('Indica --nivel (A1 a C2).');
  if (!/^[\w-]{11}$/.test(video ?? '')) throw new Error('Indica --video con sus 11 caracteres.');

  const consultar = crearConsulta(process.env.YOUTUBE_API_KEY);
  if (consultar) {
    const ficha = (await consultar([video])).get(video);
    if (ficha) {
      console.log(`«${ficha.titulo}», de ${ficha.canal}: ${ficha.segundos} s.`);
      const tope = VIDEO_MAX_SECONDS[nivel];
      if (ficha.segundos > tope) {
        console.log(
          `  Pasa de los ${tope} s de ${nivel}: solo serviría un tramo que se entienda solo.`,
        );
      }
    }
    const motivos = motivosDeVideo(ficha);
    console.log(
      motivos.length
        ? `  NO se puede publicar: ${motivos.join('; ')}.`
        : '  YouTube permite usarlo.',
    );
  } else {
    console.log('Sin YOUTUBE_API_KEY: duración, permiso y «Hecho para niños» SIN COMPROBAR.');
  }

  if (archivo) {
    const packs = buildTestLevelPacks();
    const lecciones = packs.flatMap((p) => p.units.flatMap((u) => u.lessons));
    const hasta = lecciones.findIndex((l) => l.id === leccion);
    if (hasta < 0) throw new Error(`Indica --leccion con una lección que exista: ${leccion}.`);
    const texto = fs.readFileSync(archivo, 'utf8');
    const nombres = (propios ?? '').split(',').filter(Boolean);
    const lista = (pares) =>
      pares.map(([p, n]) => (n > 1 ? `${p} (${n})` : p)).join(', ') || 'nada';
    if (listado) {
      const n = nivelDe(texto, leerLista(fs.readFileSync(listado, 'utf8')), nivel, nombres);
      console.log(
        `De nivel ${nivel} o menor: ${n.porcentaje} % de ${n.total} palabras, sin phrasal verbs (meta en A1 y A2: ${META} %).`,
      );
      console.log(`Por encima o sin nivel: ${lista(n.fuera)}.`);
    } else {
      console.log('Sin --lista: palabras del nivel SIN COMPROBAR.');
    }
    const v = vocabularioDe(texto, lecciones.slice(0, hasta + 1), nombres);
    console.log(`Ya enseñadas hasta ${leccion}: ${v.porcentaje} % de ${v.total} palabras.`);
    console.log(`Phrasal verbs nuevos, cada uno una sola pieza: ${lista(v.phrasalVerbs)}.`);
    console.log(`Palabras sin enseñar todavía: ${lista(v.nuevas)}.`);
  } else {
    console.log('Sin --transcripcion: palabras conocidas y nuevas SIN COMPROBAR.');
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
}
