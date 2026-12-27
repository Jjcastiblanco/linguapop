import { seedCourse, seedPairs, seedReadings } from '@linguapop/content';
import type { Course, MinimalPair, ReadingText, RemoteAudio } from '@linguapop/content';
import type {
  AccentAudio,
  Auth,
  ClipAudio,
  ClientVersionRemote,
  Clock,
  ContentRemote,
  ContentSource,
  DialogueAgent,
  ExamRemote,
  FeatureFlags,
  LeagueRemote,
  LevelPackRemote,
  NovaConsent,
  PackStore,
  ProgressRemote,
  Random,
  Speech,
  SummaryReviewer,
} from '@linguapop/domain';
import type { ProgressContext } from '@linguapop/domain';
import {
  createLocalProgressSink,
  touchesProgressSink,
  type LocalProgressSink,
} from './adapters/local-progress-sink';
import { createLocalStore, type StorageLike, type WebLocalStore } from './adapters/local-store';
import { createWebInstall, type WebInstall } from './adapters/web-install';
import { createWebUpdate, type WebUpdate } from './adapters/web-update';
import { createWebSound, type WebSound } from './adapters/web-sound';
import { createWebSpeech } from './adapters/web-speech';
import { createCachedContent } from './adapters/cached-content';
import { createAccentAudio } from './adapters/accent-audio';
import { unavailableClipAudio } from './adapters/clip-audio';
import { unavailableVideoPlayer, type VideoPlayer } from './adapters/youtube-player';
import { createIndexedDbPackStore } from './adapters/indexeddb-pack-store';
import { createSupabaseServices, type NativeGoogle } from './adapters/supabase';
import { unavailableNovaConsent } from './adapters/supabase-nova-consent';
import { unavailableSummaryReviewer } from './adapters/supabase-summary-reviewer';
import { unavailableExam } from './adapters/supabase-exam';
import { browserExamAudio, type ExamAudioPlayer } from './adapters/exam-audio';
import { browserExamRecorder, type ExamRecorder } from './adapters/exam-recorder';

/** Todo lo que la app necesita del exterior, ya conectado. Se crea una sola vez al arrancar. */
export type Composition = {
  clock: Clock;
  random: Random;
  store: WebLocalStore;
  progressSink: LocalProgressSink;
  content: ContentSource;
  /** El curso con el que se dibuja la app (hoy el contenido semilla; luego el publicado). */
  course: Course;
  /** Pares mínimos de «Entrena tu oído»: contenido aparte del curso. */
  pairs: MinimalPair[];
  /** Textos de «Lectura corta»: contenido aparte del curso. */
  readings: ReadingText[];
  /** Voz del navegador: habla y escucha, y dice cuándo no puede. */
  speech: Speech;
  /** Sonidos con Web Audio; respeta la preferencia de sonido del dispositivo. */
  sound: WebSound;
  /** Instalación como PWA: dice si se puede ofrecer y lanza el aviso del navegador. */
  install: WebInstall;
  /** Versión nueva de la app lista para activar (la ofrece el service worker). */
  update: WebUpdate;
  /** Cuentas y sesión; sin Supabase configurado la app es solo de invitado. */
  auth: Auth;
  /** Clave pública de Turnstile para el alta y el acceso con correo; `null` si no se pide captcha. */
  captchaSiteKey: string | null;
  /** Copia del progreso en el servidor; sin Supabase configurado no hay nada que sincronizar. */
  progressRemote: ProgressRemote;
  /** La liga semanal real; sin Supabase configurado la pantalla usa la simulada. */
  leagueRemote: LeagueRemote;
  /** Conversación libre con Nova por la función `nova`; sin Supabase configurado no está disponible. */
  dialogueAgent: DialogueAgent;
  /** Permiso de la cuenta para hablar con Nova; sin Supabase configurado no hay dónde guardarlo. */
  novaConsent: NovaConsent;
  /** Corrección del resumen de un clip por la función `resumen`; sin Supabase configurado no está disponible. */
  summaryReviewer: SummaryReviewer;
  /** Permiso de la cuenta para corregir resúmenes con IA, aparte del de Nova. */
  summaryConsent: NovaConsent;
  /** Interruptores remotos por entorno y cuenta (AD-23); sin Supabase configurado no hay a quién preguntar. */
  featureFlags: FeatureFlags;
  /** Versión mínima de la app que acepta el servidor (AD-36); sin Supabase configurado no hay a quién preguntar. */
  clientVersion: ClientVersionRemote;
  /**
   * Sale de la pantalla «Actualiza LinguaPop»: en la web activa la versión nueva que ofrece el service
   * worker (o recarga); en el APK abre la página de versiones publicadas.
   */
  openUpdate: () => void;
  /** Paquetes por nivel publicados (AD-19); sin Supabase configurado no hay qué bajar. */
  levelPackRemote: LevelPackRemote;
  /** Paquetes por nivel guardados en el dispositivo, en IndexedDB (AD-17). */
  packStore: PackStore;
  /** Audio de los clips de los paquetes; sin caché de clips (pruebas) nada está guardado ni suena. */
  clipAudio: ClipAudio;
  /** El acento con el que habla la app; sin caché de clips (pruebas) siempre es el americano. */
  accentAudio: AccentAudio;
  /** Reproductor oficial de YouTube; sin él (pruebas) ningún video se abre ni hay conexión. */
  videoPlayer: VideoPlayer;
  /** Examen de nivel por la función `examen` (AD-38); sin Supabase configurado no hay examen. */
  exam: ExamRemote;
  /** Reproductor del audio de la escucha del examen (URL firmada que entrega `exam.listen`). */
  examAudio: ExamAudioPlayer;
  /** Grabadora de las respuestas habladas del examen; también comprueba el micrófono antes de empezar. */
  examRecorder: ExamRecorder;
  /** Ofrecer «Seguir hablando con Nova» al terminar un tema (`VITE_NOVA_IA=on`). */
  novaIa: boolean;
  /** Estructura del contenido que el pliegue de eventos necesita. */
  progressContext: ProgressContext;
  /** Zona horaria del dispositivo, para decidir qué es "hoy". */
  timeZone: string;
  /** Versión del contenido con la que se marcan los eventos (0 = contenido semilla). */
  contentVersion: number;
  newId: () => string;
};

export type CompositionOverrides = Partial<
  Pick<
    Composition,
    | 'clock'
    | 'random'
    | 'timeZone'
    | 'newId'
    | 'speech'
    | 'sound'
    | 'course'
    | 'pairs'
    | 'readings'
    | 'install'
    | 'update'
    | 'auth'
    | 'captchaSiteKey'
    | 'progressRemote'
    | 'leagueRemote'
    | 'dialogueAgent'
    | 'novaConsent'
    | 'summaryReviewer'
    | 'summaryConsent'
    | 'featureFlags'
    | 'clientVersion'
    | 'openUpdate'
    | 'levelPackRemote'
    | 'exam'
    | 'examAudio'
    | 'examRecorder'
    | 'packStore'
    | 'clipAudio'
    | 'accentAudio'
    | 'videoPlayer'
    | 'novaIa'
    | 'store'
    | 'contentVersion'
  >
> & {
  storage?: StorageLike | null;
};

function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** Raíz de composición (AD-10): el único lugar que elige adaptadores concretos para esta plataforma. */
export function createComposition(overrides: CompositionOverrides = {}): Composition {
  const store = overrides.store ?? createLocalStore(overrides.storage);
  const course = overrides.course ?? seedCourse;
  // Un solo cliente de Supabase para las cuentas, la copia del progreso y la liga; solo se crea si hace falta.
  const supabase =
    overrides.auth &&
    overrides.progressRemote &&
    overrides.leagueRemote &&
    overrides.dialogueAgent &&
    overrides.featureFlags &&
    overrides.clientVersion &&
    overrides.levelPackRemote
      ? null
      : createSupabaseServices({
          url: import.meta.env.VITE_SUPABASE_URL,
          anonKey: import.meta.env.VITE_SUPABASE_ANON_KEY,
        });
  const update = overrides.update ?? createWebUpdate();
  const units = course.units.map((u) => ({ id: u.id, lessonIds: u.lessons.map((l) => l.id) }));
  const progressSink = createLocalProgressSink(store);
  // Otra pestaña cambió los eventos (por ejemplo cerró sesión y entró con otra cuenta): lo que esta
  // pestaña tenía leído ya no vale y no debe enviarse a la cuenta nueva. Solo con el `localStorage`
  // real (una composición por página) y mientras se use: en memoria, la caché es lo único que hay.
  if (typeof window !== 'undefined' && !overrides.store && overrides.storage === undefined) {
    window.addEventListener('storage', (e) => {
      if (!store.usingMemory() && touchesProgressSink(e.key)) progressSink.forget();
    });
  }
  return {
    clock: overrides.clock ?? { now: () => Date.now() },
    random: overrides.random ?? { next: () => Math.random() },
    store,
    progressSink,
    content: { load: async () => course },
    course,
    pairs: overrides.pairs ?? seedPairs,
    readings: overrides.readings ?? seedReadings,
    speech: overrides.speech ?? createWebSpeech(),
    sound: overrides.sound ?? createWebSound(),
    install: overrides.install ?? createWebInstall(),
    update,
    // La PWA no se actualiza sola (`registerType: 'prompt'`): recargar sin activar la versión nueva
    // devolvería el bundle viejo. Si aún no la ofrece el service worker, recargar la hace buscar.
    openUpdate:
      overrides.openUpdate ??
      (() => (update.available() ? update.apply() : window.location.reload())),
    auth: overrides.auth ?? supabase!.auth,
    captchaSiteKey:
      overrides.captchaSiteKey !== undefined
        ? overrides.captchaSiteKey
        : import.meta.env.VITE_TURNSTILE_SITE_KEY || null,
    progressRemote: overrides.progressRemote ?? supabase!.progressRemote,
    leagueRemote: overrides.leagueRemote ?? supabase!.leagueRemote,
    dialogueAgent: overrides.dialogueAgent ?? supabase!.dialogueAgent,
    novaConsent: overrides.novaConsent ?? supabase?.novaConsent ?? unavailableNovaConsent,
    summaryReviewer:
      overrides.summaryReviewer ?? supabase?.summaryReviewer ?? unavailableSummaryReviewer,
    summaryConsent: overrides.summaryConsent ?? supabase?.summaryConsent ?? unavailableNovaConsent,
    featureFlags: overrides.featureFlags ?? supabase!.featureFlags,
    clientVersion: overrides.clientVersion ?? supabase!.clientVersion,
    levelPackRemote: overrides.levelPackRemote ?? supabase!.levelPackRemote,
    packStore: overrides.packStore ?? createIndexedDbPackStore(),
    clipAudio: overrides.clipAudio ?? unavailableClipAudio,
    accentAudio: overrides.accentAudio ?? createAccentAudio(null),
    videoPlayer: overrides.videoPlayer ?? unavailableVideoPlayer,
    exam: overrides.exam ?? supabase?.exam ?? unavailableExam,
    examAudio: overrides.examAudio ?? browserExamAudio(),
    examRecorder: overrides.examRecorder ?? browserExamRecorder(),
    novaIa: overrides.novaIa ?? import.meta.env.VITE_NOVA_IA === 'on',
    progressContext: { units, achievements: course.achievements },
    timeZone: overrides.timeZone ?? deviceTimeZone(),
    contentVersion: overrides.contentVersion ?? 0,
    newId: overrides.newId ?? (() => crypto.randomUUID()),
  };
}

/** Versión del esquema de contenido que esta app sabe leer (la del contenido semilla). */
const CONTENT_SCHEMA_VERSION = seedCourse.schemaVersion;

/**
 * Arranque con contenido publicado (AD-5): lee del almacenamiento local el último snapshot bueno
 * (o la semilla), compone con él y pide el vigente al servidor en segundo plano para el próximo
 * arranque. No espera a la red, así que no retrasa la primera pantalla.
 */
export async function composeWithContent(
  make: (overrides: CompositionOverrides) => Composition = createComposition,
  overrides: CompositionOverrides & {
    contentRemote?: ContentRemote;
    /** Recibe el audio remoto del snapshot, y el británico, al arrancar, para quien reproduce. */
    onRemoteAudio?: (audio: RemoteAudio | undefined, audioGb: RemoteAudio | undefined) => void;
    googleSignIn?: boolean;
    nativeGoogle?: NativeGoogle;
  } = {},
): Promise<Composition> {
  const store = overrides.store ?? createLocalStore(overrides.storage);
  const supabase = createSupabaseServices(
    {
      url: import.meta.env.VITE_SUPABASE_URL,
      anonKey: import.meta.env.VITE_SUPABASE_ANON_KEY,
    },
    { google: overrides.googleSignIn, nativeGoogle: overrides.nativeGoogle },
  );
  const content = createCachedContent({
    store,
    remote: overrides.contentRemote ?? supabase.contentRemote,
    seed: overrides.course ?? seedCourse,
    schemaVersion: CONTENT_SCHEMA_VERSION,
  });
  const { course, version, readings, pairs, audio, audioGb } = await content.loadLocal();
  overrides.onRemoteAudio?.(audio, audioGb);
  const composition = make({
    auth: supabase.auth,
    progressRemote: supabase.progressRemote,
    leagueRemote: supabase.leagueRemote,
    dialogueAgent: supabase.dialogueAgent,
    novaConsent: supabase.novaConsent,
    summaryReviewer: supabase.summaryReviewer,
    summaryConsent: supabase.summaryConsent,
    featureFlags: supabase.featureFlags,
    clientVersion: supabase.clientVersion,
    levelPackRemote: supabase.levelPackRemote,
    exam: supabase.exam,
    ...overrides,
    store,
    course,
    contentVersion: version,
    // Lecturas y pares del snapshot valen si nadie pidió otros; sin ellos, la semilla.
    ...(readings && overrides.readings === undefined ? { readings } : {}),
    ...(pairs && overrides.pairs === undefined ? { pairs } : {}),
  });
  void content.refresh().catch(() => undefined);
  return composition;
}
