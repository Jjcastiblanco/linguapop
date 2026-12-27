// Videos de YouTube del contenido: qué dice YouTube de cada uno (YouTube Data API) y qué palabras de su
// transcripción aún no se enseñaron. La transcripción la consigue una persona: aquí nunca se pide a
// YouTube, y no se guarda en el paquete ni en el repositorio.
import { normalizeTerm } from '../../packages/content/src/teach.ts';
import { PHRASAL_VERBS } from './phrasal-verbs.mjs';

/** Segundos de una duración ISO 8601 de YouTube, como `PT1M35S`. */
export function segundosDe(iso) {
  const partes = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso ?? '');
  if (!partes) return 0;
  const [d, h, m, s] = partes.slice(1).map((n) => Number(n ?? 0));
  return ((d * 24 + h) * 60 + m) * 60 + s;
}

/**
 * Pregunta a YouTube por unos videos: un `Map` por id, sin los que no existen. Devuelve `undefined` si no
 * hay clave, para que quien llama lo diga. La clave viaja en la cabecera, nunca en la dirección.
 */
export function crearConsulta(clave, fetchFn = fetch) {
  if (!clave) return undefined;
  return async (ids) => {
    const url = new URL('https://www.googleapis.com/youtube/v3/videos');
    url.searchParams.set('part', 'snippet,contentDetails,status');
    url.searchParams.set('id', ids.join(','));
    url.searchParams.set('maxResults', '50');
    const res = await fetchFn(url, { headers: { 'X-goog-api-key': clave } });
    if (!res.ok) throw new Error(`YouTube respondió ${res.status} al consultar los videos.`);
    const { items = [] } = await res.json();
    return new Map(
      items.map((v) => [
        v.id,
        {
          titulo: v.snippet?.title ?? '',
          canal: v.snippet?.channelTitle ?? '',
          segundos: segundosDe(v.contentDetails?.duration),
          incrustable: v.status?.embeddable === true,
          publico: v.status?.privacyStatus !== 'private',
          // Sin el dato se toma como infantil: solo se publica lo que YouTube dice que no lo es.
          paraNinos: v.status?.madeForKids !== false,
        },
      ]),
    );
  };
}

/** Por qué no se puede publicar un video, según YouTube; `ficha` es `undefined` si no existe. */
export function motivosDeVideo(ficha, fin = 0) {
  if (!ficha) return ['no existe en YouTube'];
  return [
    ...(ficha.publico ? [] : ['es privado']),
    ...(ficha.incrustable ? [] : ['su dueño no deja mostrarlo fuera de YouTube']),
    ...(ficha.paraNinos ? ['está marcado «Hecho para niños»'] : []),
    ...(fin > ficha.segundos ? [`dura ${ficha.segundos} s y el tramo termina en ${fin}`] : []),
  ];
}

/** Los problemas de los videos de un paquete, con la forma de los del validador. */
export async function problemasDeVideos(pack, consultar) {
  const videos = pack.units.flatMap((u) =>
    (u.videos ?? []).map((v) => ({ where: `${u.id}.${v.id}`, ...v })),
  );
  if (videos.length === 0) return [];
  if (!consultar) {
    return [
      {
        code: 'video',
        where: 'videos',
        message: 'falta YOUTUBE_API_KEY para comprobar los videos con YouTube',
      },
    ];
  }
  const ids = [...new Set(videos.map((v) => v.youtubeId))];
  const fichas = new Map();
  for (let i = 0; i < ids.length; i += 50) {
    for (const [id, ficha] of await consultar(ids.slice(i, i + 50))) fichas.set(id, ficha);
  }
  return videos.flatMap((v) =>
    motivosDeVideo(fichas.get(v.youtubeId), v.end).map((message) => ({
      code: 'video',
      where: v.where,
      message,
    })),
  );
}

// Vocabulario ----------------------------------------------------------------------------------

const CONTRACCIONES = { m: 'am', re: 'are', s: 'is', ll: 'will', ve: 'have', d: 'would' };
const NEGADAS = { "can't": ['can', 'not'], "won't": ['will', 'not'] };

/** Las palabras de un texto, con las contracciones separadas: «I'm» son «i» y «am». */
function palabrasDe(texto) {
  return normalizeTerm(texto.replaceAll('’', "'"))
    .split(' ')
    .filter((p) => /\p{L}/u.test(p))
    .flatMap((p) => {
      if (NEGADAS[p]) return NEGADAS[p];
      if (p.endsWith("n't")) return [p.slice(0, -3), 'not'];
      const [, base, cola] = /^(.+)'(m|re|s|ll|ve|d)$/.exec(p) ?? [];
      return base ? [base, CONTRACCIONES[cola]] : [p.replace(/^'+|'+$/g, '')];
    })
    .filter(Boolean);
}

/** Hasta cuántas palabras pueden ir en medio: «turn the big light off». */
const EN_MEDIO = 3;

/** Los phrasal verbs de una frase, también separados, con las posiciones de sus palabras. */
function phrasalVerbsDe(palabras) {
  const hallados = [];
  palabras.forEach((palabra, i) => {
    for (const { formas, particula, separable, nombre } of PHRASAL_VERBS) {
      if (!formas.includes(palabra)) continue;
      const limite = i + 1 + (separable ? EN_MEDIO : 0);
      const j = palabras.findIndex((p, k) => k > i && k <= limite && p === particula);
      if (j > 0) hallados.push({ nombre, posiciones: [i, j] });
    }
  });
  return hallados;
}

/**
 * Compara una transcripción con lo enseñado en las tarjetas de las lecciones dadas. Un phrasal verb es una
 * sola pieza: si no se enseñó entero cuenta como nuevo, aunque se conozcan sus dos palabras.
 */
export function vocabularioDe(transcripcion, lecciones) {
  const conocidas = new Set();
  const piezas = new Set();
  for (const tarjeta of lecciones.flatMap((l) => l.teach ?? [])) {
    const palabras = palabrasDe(tarjeta.en);
    palabras.forEach((p) => conocidas.add(p));
    phrasalVerbsDe(palabras).forEach((v) => piezas.add(v.nombre));
  }
  let total = 0;
  let sabidas = 0;
  const nuevas = new Map();
  const phrasalVerbs = new Map();
  const sumar = (mapa, clave) => mapa.set(clave, (mapa.get(clave) ?? 0) + 1);
  // Por frases: una partícula de la frase siguiente no forma un phrasal verb con esta.
  for (const frase of transcripcion.split(/[.!?\n]+/)) {
    const palabras = palabrasDe(frase);
    const enPieza = new Set();
    for (const { nombre, posiciones } of phrasalVerbsDe(palabras)) {
      if (piezas.has(nombre)) continue;
      sumar(phrasalVerbs, nombre);
      posiciones.forEach((i) => enPieza.add(i));
    }
    palabras.forEach((palabra, i) => {
      total += 1;
      if (enPieza.has(i)) return;
      if (conocidas.has(palabra)) sabidas += 1;
      else sumar(nuevas, palabra);
    });
  }
  const porUso = (mapa) => [...mapa].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return {
    total,
    porcentaje: total ? Math.floor((100 * sabidas) / total) : 0,
    nuevas: porUso(nuevas),
    phrasalVerbs: porUso(phrasalVerbs),
  };
}
