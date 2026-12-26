import {
  Fragment,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useStore } from 'zustand';
import { LEVELS, type Course } from '@linguapop/content';
import {
  clientVersionGate,
  createCallStore,
  createClientVersionStore,
  createLessonSessionStore,
  createProgressStore,
  createToastStore,
  createUiStore,
  createCurriculumFlagStore,
  createConnectivityStore,
  createLevelPacksStore,
  notifyProgress,
  startNotifications,
  startClientVersionRefresh,
  startCurriculumFlagRefresh,
  startLevelPacks,
  startAccentAudio,
  startPackAudio,
  startProgressSync,
  type CallStore,
  type ClientVersionStore,
  type CurriculumFlagStore,
  type CallStoreState,
  type ConnectivityStore,
  type LevelPacksState,
  type LevelPacksStore,
  type LessonSessionState,
  type LessonSessionStore,
  type ProgressStore,
  type ProgressStoreState,
  type ToastStore,
  type UiState,
  type UiStore,
} from '../stores';
import { setInterfaceLanguage } from '../i18n';
import type { Composition } from '.';

export type AppServices = {
  composition: Composition;
  progress: ProgressStore;
  ui: UiStore;
  lesson: LessonSessionStore;
  call: CallStore;
  toast: ToastStore;
  /** Interruptor «currículo nuevo» (AD-23): elige qué muestra la pestaña Aprender. */
  curriculumFlag: CurriculumFlagStore;
  /** Paquetes de los niveles abiertos en el dispositivo (AD-17); solo corre con el interruptor encendido. */
  levelPacks: LevelPacksStore;
  /** ¿Hay conexión? Alimenta el banner sin conexión del currículo nuevo. */
  connectivity: ConnectivityStore;
  /** Versión mínima de la app (AD-36): por debajo, «Actualiza LinguaPop» y sin sincronizar. */
  clientVersion: ClientVersionStore;
  /** Pide una sincronización ya (por ejemplo, para bajar el nivel aprobado al volver del examen). */
  requestSync: () => void;
};

const AppContext = createContext<AppServices | null>(null);

/** Crea los almacenes sobre una composición y los entrega a toda la app. */
export function createServices(composition: Composition): AppServices {
  const ui = createUiStore(composition.store);
  // El sonido obedece a la preferencia del dispositivo.
  composition.sound.setEnabledSource(() => ui.getState().sound);
  const toast = createToastStore();
  const progress = createProgressStore(composition, {
    onRecorded: (prev, next) => notifyProgress(composition, toast, prev, next),
  });
  const curriculumFlag = createCurriculumFlagStore(composition.store, composition.featureFlags);
  const lesson = createLessonSessionStore(
    composition,
    progress,
    () => curriculumFlag.getState().enabled,
  );
  const call = createCallStore(composition, progress);
  startNotifications(composition, toast, lesson, call);
  const clientVersion = createClientVersionStore(composition.store, composition.clientVersion);
  // Al entrar o salir una cuenta se vuelve a preguntar por la mínima, como con el interruptor.
  startClientVersionRefresh(composition.auth, clientVersion);
  // Una app vieja, o que aún no sabe la mínima, no envía ni trae eventos.
  const sync = startProgressSync(composition, progress, clientVersionGate(clientVersion));
  // Al entrar o salir una cuenta, el interruptor puede cambiar: se vuelve a preguntar.
  startCurriculumFlagRefresh(composition.auth, curriculumFlag);
  const connectivity = createConnectivityStore();
  const levelPacks = createLevelPacksStore({
    packs: composition.packStore,
    remote: composition.levelPackRemote,
  });
  // Con el interruptor apagado no se lee ni se baja nada; si se enciende después, arranca entonces.
  // Los niveles que se bajan siguen al progreso: los aprobados y TU NIVEL.
  startLevelPacks(curriculumFlag, levelPacks, connectivity, progress);
  startPackAudio(curriculumFlag, levelPacks, composition.clipAudio, connectivity);
  startAccentAudio(ui, composition.accentAudio, connectivity);
  return {
    composition,
    progress,
    ui,
    lesson,
    call,
    toast,
    curriculumFlag,
    levelPacks,
    connectivity,
    clientVersion,
    requestSync: sync.requestSync,
  };
}

export function AppProvider({
  services,
  children,
}: {
  services: AppServices;
  children: ReactNode;
}) {
  const value = useMemo(() => services, [services]);
  return (
    <AppContext.Provider value={value}>
      <LanguageBoundary services={services}>{children}</LanguageBoundary>
    </AppContext.Provider>
  );
}

/**
 * Fija el idioma de la interfaz según el modo inmersión del progreso. Al cambiar de idioma el
 * árbol se vuelve a montar (la clave cambia): `t` no es reactiva, así que todo se recalcula.
 */
function LanguageBoundary({ services, children }: { services: AppServices; children: ReactNode }) {
  const immersion = useStore(services.progress, (s) => s.progress.settings.immersion === true);
  const language = immersion ? 'en' : 'es';
  setInterfaceLanguage(language);
  // Los lectores de pantalla y el corrector del navegador usan el idioma del documento.
  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);
  return <Fragment key={language}>{children}</Fragment>;
}

export function useServices(): AppServices {
  const services = useContext(AppContext);
  if (!services) throw new Error('Falta el AppProvider');
  return services;
}

export function useProgress<T>(selector: (s: ProgressStoreState) => T): T {
  return useStore(useServices().progress, selector);
}

export function useUi<T>(selector: (s: UiState) => T): T {
  return useStore(useServices().ui, selector);
}

export function useLesson<T>(selector: (s: LessonSessionState) => T): T {
  return useStore(useServices().lesson, selector);
}

export function useCall<T>(selector: (s: CallStoreState) => T): T {
  return useStore(useServices().call, selector);
}

/** ¿Está encendido el currículo nuevo A1–C2 para esta sesión? (último valor conocido) */
export function useCurriculumFlag(): boolean {
  return useStore(useServices().curriculumFlag, (s) => s.enabled);
}

/** ¿Está la app por debajo de la versión mínima conocida? (pantalla «Actualiza LinguaPop») */
export function useOutdated(): boolean {
  return useStore(useServices().clientVersion, (s) => s.outdated);
}

/** Estado de los paquetes por nivel (descargando, listo, sin descargar…). */
export function useLevelPacks<T>(selector: (s: LevelPacksState) => T): T {
  return useStore(useServices().levelPacks, selector);
}

/** Unidades de los paquetes de niveles ya cargados, en orden A1–C2 (para el repaso). */
export function useLevelUnits(): ReadonlyArray<Course['units']> {
  const packs = useLevelPacks((s) => s.packs);
  return useMemo(() => LEVELS.flatMap((l) => (packs[l] ? [packs[l].units] : [])), [packs]);
}

/** ¿Hay conexión ahora mismo? */
export function useOnline(): boolean {
  return useStore(useServices().connectivity, (s) => s.online);
}

/** Cómo va el audio británico en este dispositivo. */
export function useAccentStatus() {
  const { accentAudio } = useServices().composition;
  return useSyncExternalStore(accentAudio.subscribe, accentAudio.status);
}

/** ¿Se puede ofrecer instalar la app ahora mismo? */
export function useInstallAvailable(): boolean {
  const { install } = useServices().composition;
  return useSyncExternalStore(install.subscribe, install.available);
}

/** ¿Hay una versión nueva de la app lista para activar? */
export function useUpdateAvailable(): boolean {
  const { update } = useServices().composition;
  return useSyncExternalStore(update.subscribe, update.available);
}

/** La cuenta con la sesión abierta, o `null` si es invitado. */
export function useAccount() {
  const { auth } = useServices().composition;
  return useSyncExternalStore(auth.subscribe, auth.account);
}
