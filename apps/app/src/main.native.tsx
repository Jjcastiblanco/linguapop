import { createBrowserRouter } from 'react-router';
import { startApp } from './bootstrap';
import { composeWithContent } from './composition';
import { createClipAudio } from './composition/adapters/clip-audio';
import { createIndexedDbPackStore } from './composition/adapters/indexeddb-pack-store';
import { browserRecordingsEnv, withRecordings } from './composition/adapters/recorded-speech';
import { createNativeComposition } from './composition/native';
import { createNativeGoogle } from './composition/native/native-google';
import { createNativeSpeech } from './composition/native/native-speech';
import { appRoutes } from './routes';

// Arranque del APK: sin service worker (la app va empaquetada) y con la composición nativa.
// Google en el APK usa el selector nativo, no la redirección web; sin el ID del cliente web de
// Google (público) la app ofrece solo correo y contraseña.
const googleWebClientId = import.meta.env.VITE_GOOGLE_WEB_CLIENT_ID;

const packStore = createIndexedDbPackStore();
const recordings = browserRecordingsEnv(packStore);

void composeWithContent(createNativeComposition, {
  speech: withRecordings(createNativeSpeech(), recordings),
  packStore,
  clipAudio: createClipAudio(recordings),
  onRemoteAudio: (audio) =>
    void recordings.remote.use(audio).catch((e: unknown) => console.warn('Audio remoto:', e)),
  googleSignIn: false,
  nativeGoogle: googleWebClientId ? createNativeGoogle(googleWebClientId) : undefined,
}).then((composition) => startApp(composition, { router: createBrowserRouter(appRoutes) }));
