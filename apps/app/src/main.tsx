import { createBrowserRouter } from 'react-router';
import { registerSW } from 'virtual:pwa-register';
import { startApp } from './bootstrap';
import { composeWithContent } from './composition';
import { createWebUpdate } from './composition/adapters/web-update';
import { createAccentAudio } from './composition/adapters/accent-audio';
import { createClipAudio } from './composition/adapters/clip-audio';
import { createYouTubePlayer } from './composition/adapters/youtube-player';
import { createIndexedDbPackStore } from './composition/adapters/indexeddb-pack-store';
import { browserRecordingsEnv, withRecordings } from './composition/adapters/recorded-speech';
import { createWebSpeech } from './composition/adapters/web-speech';
import { withWhisperRecognition } from './composition/adapters/web-recognition';
import { appRoutes } from './routes';

const update = createWebUpdate();

// El service worker deja la app instalable y disponible sin conexión. Una versión nueva no se
// activa sola (recargar cortaría una lección): se avisa y el estudiante decide cuándo actualizar.
if (import.meta.env.PROD) {
  const activate = registerSW({
    immediate: true,
    onNeedRefresh: () => update.offer(() => void activate(true)),
    onRegisteredSW: (_url, registration) => {
      if (!registration) return;
      // Una sesión larga o una app instalada y siempre abierta también se entera de las versiones nuevas.
      const check = () => void registration.update().catch(() => undefined);
      setInterval(check, 60 * 60 * 1000);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') check();
      });
    },
  });
}

const packStore = createIndexedDbPackStore();
const recordings = browserRecordingsEnv(packStore);
const accentAudio = createAccentAudio(recordings.remote);

void composeWithContent(undefined, {
  update,
  speech: withRecordings(
    withWhisperRecognition(createWebSpeech(undefined, accentAudio.current)),
    recordings,
    accentAudio.current,
  ),
  packStore,
  clipAudio: createClipAudio(recordings),
  accentAudio,
  videoPlayer: createYouTubePlayer(),
  onRemoteAudio: (audio, audioGb) =>
    void recordings.remote
      .use(audio, audioGb)
      .catch((e: unknown) => console.warn('Audio remoto:', e)),
}).then((composition) => startApp(composition, { router: createBrowserRouter(appRoutes) }));
