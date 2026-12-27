// Flujo de la herramienta de publicación (épica 13, historia 13.6). Todo lo que toca la red o el
// disco entra por parámetros, así se prueba sin base de datos. Nada aquí se salta el servidor: quien
// puede guardar o publicar lo decide el rol de la cuenta (13.8); la herramienta solo evita pedir
// lo que sabe que fallará y, sobre todo, no deja pasar contenido que el validador rechaza.
import {
  buildContent,
  neededAudio,
  planAudio,
  stableStringify,
  summarizeChange,
} from '../../packages/content/src/publish.ts';
import { validateContent } from '../../packages/content/src/validate.ts';
import {
  LevelPackSchema,
  buildPackContent,
  neededClipAudio,
  neededPackAudio,
  validatePack,
} from '../../packages/content/src/level-pack.ts';
import { LEVELS } from '../../packages/content/src/schema.ts';
import { problemasDeVideos } from './videos.mjs';

export class ContenidoInvalido extends Error {
  constructor(problems) {
    super(
      `El contenido no pasa la validación (${problems.length}):\n${problems
        .map((p) => `  - ${p.where}: ${p.message}`)
        .join('\n')}`,
    );
    this.problems = problems;
  }
}

const SIN_EXTENSION = (nombre) => nombre.replace(/\.mp3$/, '');

/** Arma el contenido a publicar y lo valida; no toca la red. */
export function preparar({ fuente, bundledKeys, uploadedKeys = new Set(), baseUrl }) {
  const needed = neededAudio(fuente);
  const plan = planAudio(needed, bundledKeys, uploadedKeys);
  const audio = { baseUrl, keys: plan.remote };
  // El audio británico va aparte y entero: nada de él viene empaquetado en la app.
  const neededGb = neededAudio(fuente, 'gb');
  const planGb = planAudio(neededGb, new Set(), uploadedKeys);
  const audioGb = { baseUrl, keys: planGb.remote };
  // La comprobación de audio de aquí vale por construcción (todo lo necesario está empaquetado o en
  // el plan): la que de verdad lo comprueba es `revisar`, que mira el bucket.
  const result = validateContent(
    { course: fuente.course, readings: fuente.readings, pairs: fuente.pairs, audio, audioGb },
    { audioKeys: new Set(needed.keys()) },
  );
  // Se guarda lo validado (datos ya parseados, sin campos desconocidos), no el JSON crudo.
  const content = result.ok
    ? buildContent(result.content, result.content.audio ?? null, result.content.audioGb ?? null)
    : null;
  return { needed, plan, neededGb, planGb, content, problems: result.ok ? [] : result.problems };
}

/** Exige que la sesión tenga uno de los roles permitidos; devuelve el rol. */
export async function exigirRol(api, permitidos) {
  const role = await api.myRole();
  if (!permitidos.includes(role)) {
    throw new Error(
      `Tu cuenta tiene el rol «${role ?? 'sin perfil'}»; hace falta ${permitidos.join(' o ')}.`,
    );
  }
  return role;
}

const SUBIDAS_A_LA_VEZ = 8;

/** Genera de a uno el audio que falta de los dos acentos y lo sube de a varios; si una subida falla, para. */
async function subirAudio({ api, listo, generar, log }) {
  const faltan = [
    ...listo.plan.toGenerate.map((clave) => [clave, listo.needed.get(clave)]),
    ...listo.planGb.toGenerate.map((clave) => [clave, listo.neededGb.get(clave)]),
  ];
  log(
    `${listo.plan.remote.length} clips remotos y ${listo.planGb.remote.length} británicos, ${faltan.length} por generar y subir`,
  );
  let n = 0;
  // Una subida fallida se queda aquí, y la siguiente espera la encuentra y lanza.
  const enCurso = new Set();
  for (const [clave, texto] of faltan) {
    const mp3 = await generar(texto);
    if (enCurso.size >= SUBIDAS_A_LA_VEZ) await Promise.race(enCurso);
    const subida = api.uploadAudio(clave, mp3).then((resultado) => {
      enCurso.delete(subida);
      n += 1;
      if (n % 10 === 0 || n === faltan.length) log(`  ${n}/${faltan.length} (${resultado})`);
    });
    subida.catch(() => undefined);
    enCurso.add(subida);
  }
  await Promise.all(enCurso);
}

/** Valida, genera y sube el audio que falta y guarda el borrador. Con contenido inválido no cambia nada. */
export async function crearBorrador({ api, fuente, bundledKeys, generar, schemaVersion, log }) {
  await exigirRol(api, ['author', 'publisher']);
  const subidas = new Set([...(await api.audioNames())].map(SIN_EXTENSION));
  const listo = preparar({ fuente, bundledKeys, uploadedKeys: subidas, baseUrl: api.publicBase() });
  if (listo.problems.length > 0) throw new ContenidoInvalido(listo.problems);

  await subirAudio({ api, listo, generar, log });

  const [guardado] = await api.rpc('save_content_draft', {
    p_schema_version: schemaVersion,
    p_content: listo.content,
  });
  const publicado = await api.published(schemaVersion);
  return {
    version: guardado.version,
    changes: summarizeChange(publicado?.content, listo.content),
  };
}

/**
 * Que el audio remoto de un borrador sea de este proyecto y que cada clip se sirva por su dirección
 * pública. Solo se piden clips a la dirección de este proyecto, nunca a la que escriba un borrador
 * ajeno.
 */
async function problemasDeAudio(api, audio, concurrency, pieza = 'audio') {
  const problems = [];
  const propia = audio.baseUrl === api.publicBase();
  if (!propia) {
    problems.push({
      code: 'audio-schema',
      where: `${pieza}.baseUrl`,
      message: `no es la dirección pública de este proyecto (${api.publicBase()})`,
    });
  }
  const faltan = [];
  const cola = propia && Array.isArray(audio.keys) ? [...audio.keys] : [];
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (let clave = cola.shift(); clave; clave = cola.shift()) {
        if (!(await api.audioPublic(audio.baseUrl, clave).catch(() => false))) faltan.push(clave);
      }
    }),
  );
  for (const clave of faltan.sort()) {
    problems.push({
      code: 'audio-missing',
      where: `${pieza}.${clave}`,
      message: 'el clip no se sirve desde el bucket público',
    });
  }
  return problems;
}

/** Lee el borrador abierto y lo vuelve a validar tal como lo vería la app; comprueba que el audio exista. */
export async function revisar({ api, bundledKeys, schemaVersion, concurrency = 8 }) {
  const draft = await api.draft(schemaVersion);
  if (!draft) return null;
  const content = draft.content;
  const { audio, audioGb } = content;
  const audioKeys = new Set([...bundledKeys, ...(audio?.keys ?? [])]);
  const result = validateContent(
    { course: content, readings: content.readings, pairs: content.pairs, audio, audioGb },
    { audioKeys },
  );
  const problems = result.ok ? [] : [...result.problems];
  if (result.ok) {
    // Lo guardado debe ser exactamente lo validado: un campo que el validador no reconoce no se publica.
    const esperado = buildContent(
      result.content,
      result.content.audio ?? null,
      result.content.audioGb ?? null,
    );
    if (stableStringify(esperado) !== stableStringify(content)) {
      problems.push({
        code: 'course-schema',
        where: '(raíz)',
        message: 'el borrador trae campos que el validador no reconoce o difiere de lo validado',
      });
    }
  }
  if (audio) problems.push(...(await problemasDeAudio(api, audio, concurrency)));
  if (audioGb) problems.push(...(await problemasDeAudio(api, audioGb, concurrency, 'audioGb')));
  const publicado = await api.published(schemaVersion);
  return {
    version: draft.version,
    updatedAt: draft.updated_at,
    problems,
    changes: summarizeChange(publicado?.content, content),
  };
}

/** Publica el borrador revisado. Sin `confirmar` solo muestra qué se publicaría. */
export async function publicar({
  api,
  bundledKeys,
  schemaVersion,
  confirmar,
  version,
  revision: huella,
}) {
  await exigirRol(api, ['publisher']);
  const revision = await revisar({ api, bundledKeys, schemaVersion });
  if (!revision) throw new Error('No hay un borrador para publicar.');
  if (revision.problems.length > 0) throw new ContenidoInvalido(revision.problems);
  if (!confirmar) return { ...revision, publicado: false };
  if (version !== revision.version) {
    throw new Error(
      `El borrador es la versión ${revision.version}, no la ${version ?? '(sin indicar)'}: revisa y confirma con --version ${revision.version}.`,
    );
  }
  // La huella es la que imprimió `revisar`: si el autor reemplazó el borrador después, ya no coincide
  // y no se publica algo que quien publica no vio.
  // Sin huella no se dice cuál es: obligaría a publicar algo sin haberlo revisado.
  if (!huella) {
    throw new Error(
      'Falta --revision: copia el comando completo que imprime `pnpm contenido revisar`.',
    );
  }
  if (huella !== revision.updatedAt) {
    throw new Error(
      'El borrador cambió desde que se revisó. Vuelve a correr `pnpm contenido revisar`.',
    );
  }
  await api.rpc('publish_content', {
    p_schema_version: schemaVersion,
    p_version: revision.version,
    p_updated_at: revision.updatedAt,
  });
  return { ...revision, publicado: true };
}

/**
 * El comando exacto para publicar lo revisado, con su huella (`updatedAt` del borrador) entre comillas:
 * `publicar` la exige, así que la sugerencia que imprime `revisar` debe poder copiarse tal cual.
 */
export function comandoPublicar({ version, updatedAt, nivel }) {
  const deNivel = nivel ? ` --nivel ${nivel}` : '';
  return `pnpm contenido publicar${deNivel} --version ${version} --revision "${updatedAt}" --confirmar`;
}

// Paquetes por nivel ----------------------------------------------------------------------------
// El mismo flujo para un `LevelPack` (`schema_version` 2) de un solo nivel, en `content_pack`. No
// toca las tablas de la versión 1. Lo que se evalúa debe estar enseñado en el propio paquete o en
// los niveles inferiores publicados, uno por nivel (el que apunta su `latest`).

/** Si el texto es un código de nivel (`A1` … `C2`). */
export const esNivel = (nivel) => LEVELS.includes(nivel);

/** Los paquetes publicados vigentes de los niveles inferiores a `nivel`, ya leídos con el esquema. */
export async function nivelesInferiores(api, nivel) {
  const rango = LEVELS.indexOf(nivel);
  const inferiores = rango > 0 ? LEVELS.slice(0, rango) : [];
  const packs = [];
  for (const inferior of inferiores) {
    const publicado = await api.publishedPack(inferior);
    if (!publicado) continue;
    const leido = LevelPackSchema.safeParse(publicado.content);
    if (!leido.success) {
      throw new Error(
        `El paquete publicado de ${inferior} (versión ${publicado.version}) no se puede leer con el esquema actual.`,
      );
    }
    packs.push(leido.data);
  }
  return packs;
}

/** Las claves de audio que pide un paquete crudo, o ninguna si ni siquiera se pueden recorrer. */
function audioDeCrudo(pack, acento) {
  try {
    return neededPackAudio(pack, acento);
  } catch {
    return new Map();
  }
}

/** Arma el paquete a publicar y lo valida con los niveles inferiores dados; no toca la red. */
export function prepararNivel({
  pack,
  lowerPacks = [],
  bundledKeys,
  uploadedKeys = new Set(),
  baseUrl,
}) {
  const primero = validatePack(pack, { lowerPacks });
  const needed = primero.ok ? neededPackAudio(primero.pack) : audioDeCrudo(pack);
  // El audio de los clips viaja siempre con el paquete, aunque una línea ya venga empaquetada.
  const deClips = primero.ok ? neededClipAudio(primero.pack) : new Map();
  const empaquetadas = new Set([...bundledKeys].filter((clave) => !deClips.has(clave)));
  const plan = planAudio(needed, empaquetadas, uploadedKeys);
  const neededGb = primero.ok ? neededPackAudio(primero.pack, 'gb') : audioDeCrudo(pack, 'gb');
  const planGb = planAudio(neededGb, new Set(), uploadedKeys);
  const partes = { needed, plan, neededGb, planGb };
  if (!primero.ok) return { ...partes, content: null, problems: primero.problems };
  // Se guarda lo validado (sin campos desconocidos) con el audio calculado aquí, y se vuelve a
  // validar así: la comprobación de audio vale por construcción, la de `baseUrl` no.
  const content = buildPackContent(
    primero.pack,
    { baseUrl, keys: plan.remote },
    { baseUrl, keys: planGb.remote },
  );
  const result = validatePack(content, { lowerPacks, audioKeys: new Set(needed.keys()) });
  return {
    ...partes,
    content: result.ok ? content : null,
    problems: result.ok ? [] : result.problems,
  };
}

/**
 * Valida el paquete de un nivel contra los inferiores publicados, genera y sube el audio que falta
 * y guarda el borrador de ese nivel. Con un paquete inválido no cambia nada.
 */
export async function crearBorradorNivel({ api, nivel, pack, bundledKeys, generar, log }) {
  await exigirRol(api, ['author', 'publisher']);
  if (!esNivel(nivel)) throw new Error(`Nivel no válido: ${nivel}.`);
  if (pack?.level !== nivel) {
    throw new Error(`El paquete es del nivel ${pack?.level ?? '(sin nivel)'}, no del ${nivel}.`);
  }
  const lowerPacks = await nivelesInferiores(api, nivel);
  const subidas = new Set([...(await api.audioNames())].map(SIN_EXTENSION));
  const listo = prepararNivel({
    pack,
    lowerPacks,
    bundledKeys,
    uploadedKeys: subidas,
    baseUrl: api.publicBase(),
  });
  if (listo.problems.length > 0) throw new ContenidoInvalido(listo.problems);

  await subirAudio({ api, listo, generar, log });

  const [guardado] = await api.rpc('save_pack_draft', { p_level: nivel, p_content: listo.content });
  const publicado = await api.publishedPack(nivel);
  return {
    version: guardado.version,
    changes: summarizeChange(publicado?.content, listo.content),
  };
}

/**
 * Lee el borrador abierto de un nivel y lo vuelve a validar con los inferiores publicados y su audio. Si
 * trae videos, `consultarVideos` pregunta a YouTube si se pueden publicar; sin poder preguntar, no pasa.
 */
export async function revisarNivel({ api, nivel, bundledKeys, consultarVideos, concurrency = 8 }) {
  if (!esNivel(nivel)) throw new Error(`Nivel no válido: ${nivel}.`);
  const draft = await api.draftPack(nivel);
  if (!draft) return null;
  const content = draft.content;
  const audio = content?.audio;
  const audioGb = content?.audioGb;
  const audioKeys = new Set([...bundledKeys, ...(Array.isArray(audio?.keys) ? audio.keys : [])]);
  const lowerPacks = await nivelesInferiores(api, nivel);
  const result = validatePack(content, { lowerPacks, audioKeys });
  const problems = result.ok ? [] : [...result.problems];
  if (result.ok) {
    if (result.pack.level !== nivel) {
      problems.push({
        code: 'pack-schema',
        where: 'level',
        message: `el borrador es del nivel ${result.pack.level}, no del ${nivel}`,
      });
    }
    // Lo guardado debe ser exactamente lo validado: un campo que el validador no reconoce no se publica.
    const esperado = buildPackContent(
      result.pack,
      result.pack.audio ?? null,
      result.pack.audioGb ?? null,
    );
    if (stableStringify(esperado) !== stableStringify(content)) {
      problems.push({
        code: 'pack-schema',
        where: '(raíz)',
        message: 'el borrador trae campos que el validador no reconoce o difiere de lo validado',
      });
    }
  }
  if (result.ok) problems.push(...(await problemasDeVideos(result.pack, consultarVideos)));
  if (audio && typeof audio === 'object') {
    problems.push(...(await problemasDeAudio(api, audio, concurrency)));
  }
  if (audioGb && typeof audioGb === 'object') {
    problems.push(...(await problemasDeAudio(api, audioGb, concurrency, 'audioGb')));
  }
  const publicado = await api.publishedPack(nivel);
  return {
    nivel,
    version: draft.version,
    updatedAt: draft.updated_at,
    problems,
    changes: summarizeChange(publicado?.content, content),
  };
}

/** Publica el borrador revisado de un nivel. Sin `confirmar` solo muestra qué se publicaría. */
export async function publicarNivel({
  api,
  nivel,
  bundledKeys,
  consultarVideos,
  confirmar,
  version,
  revision: huella,
}) {
  await exigirRol(api, ['publisher']);
  const revision = await revisarNivel({ api, nivel, bundledKeys, consultarVideos });
  if (!revision) throw new Error(`No hay un borrador de ${nivel} para publicar.`);
  if (revision.problems.length > 0) throw new ContenidoInvalido(revision.problems);
  if (!confirmar) return { ...revision, publicado: false };
  if (version !== revision.version) {
    throw new Error(
      `El borrador de ${nivel} es la versión ${revision.version}, no la ${version ?? '(sin indicar)'}: revisa y confirma con --version ${revision.version}.`,
    );
  }
  if (!huella) {
    throw new Error(
      `Falta --revision: copia el comando completo que imprime \`pnpm contenido revisar --nivel ${nivel}\`.`,
    );
  }
  if (huella !== revision.updatedAt) {
    throw new Error(
      `El borrador cambió desde que se revisó. Vuelve a correr \`pnpm contenido revisar --nivel ${nivel}\`.`,
    );
  }
  await api.rpc('publish_pack', {
    p_level: nivel,
    p_version: revision.version,
    p_updated_at: revision.updatedAt,
  });
  return { ...revision, publicado: true };
}

/**
 * Valor de `--<nombre>` en los argumentos. Si falta, o lo que sigue es otra opción (`--revision
 * --confirmar`), no hay valor: así un `--revision` vacío no se toma como la huella `--confirmar`.
 */
export function leerOpcion(args, nombre) {
  const i = args.indexOf(`--${nombre}`);
  if (i < 0) return undefined;
  const valor = args[i + 1];
  return valor === undefined || valor.startsWith('--') ? undefined : valor;
}
