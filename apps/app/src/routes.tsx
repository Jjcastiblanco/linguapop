import { Navigate, Outlet, type RouteObject } from 'react-router';
import { LearnScreen } from './screens/learn/LearnScreen';
import { WorldScreen } from './screens/learn/WorldScreen';
import { WorldLessonScreen } from './screens/lesson/WorldLessonScreen';
import { ExamPrep } from './screens/exam/ExamPrep';
import { ExamScreen } from './screens/exam/ExamScreen';
import { ClipScreen } from './screens/clip/ClipScreen';
import { VideoScreen } from './screens/video/VideoScreen';
import { CallScreen } from './screens/call/CallScreen';
import { LeaguesScreen } from './screens/leagues/LeaguesScreen';
import { ProfileScreen } from './screens/profile/ProfileScreen';
import { LessonScreen } from './screens/lesson/LessonScreen';
import { PracticeScreen } from './screens/practice/PracticeScreen';
import { ReadingScreen } from './screens/practice/ReadingScreen';
import { EarTrainingScreen } from './screens/practice/EarTrainingScreen';
import { PracticeSessionScreen } from './screens/practice/PracticeSessionScreen';
import { LegalScreen } from './screens/legal/LegalScreen';
import { AppShell } from './shell/AppShell';
import { Toaster } from './ui/Toaster';
import { UpdateRequired } from './ui/UpdateRequired';
import { useOutdated } from './composition/context';

/**
 * Rutas de la app. Atrás cierra una pantalla sin salir de la app. La lección y la llamada ocupan
 * toda la pantalla (sin barras), por eso van fuera del marco; sus historias reemplazan los marcadores.
 */
const screens: RouteObject[] = [
  {
    path: '/',
    element: <AppShell />,
    children: [
      { index: true, element: <Navigate to="/aprender" replace /> },
      { path: 'aprender', element: <LearnScreen /> },
      { path: 'mundo/:level', element: <WorldScreen /> },
      { path: 'mundo/:level/preparacion', element: <ExamPrep /> },
      { path: 'practicar', element: <PracticeScreen /> },
      { path: 'ligas', element: <LeaguesScreen /> },
      { path: 'perfil', element: <ProfileScreen /> },
    ],
  },
  { path: '/practicar/oido', element: <EarTrainingScreen /> },
  { path: '/practicar/lectura', element: <ReadingScreen /> },
  { path: '/practicar/sesion', element: <PracticeSessionScreen /> },
  { path: '/leccion/:unitId/:lessonId', element: <LessonScreen /> },
  { path: '/mundo/:level/leccion/:unitId/:lessonId', element: <WorldLessonScreen /> },
  { path: '/mundo/:level/clip/:unitId/:clipId', element: <ClipScreen /> },
  { path: '/mundo/:level/video/:unitId/:videoId', element: <VideoScreen /> },
  { path: '/mundo/:level/examen', element: <ExamScreen key="examen" mode="examen" /> },
  {
    path: '/mundo/:level/simulacro',
    element: <ExamScreen key="simulacro" mode="simulacro" />,
  },
  { path: '/llamada', element: <CallScreen /> },
  { path: '/privacidad', element: <LegalScreen doc="privacy" /> },
  { path: '/terminos', element: <LegalScreen doc="terms" /> },
  { path: '*', element: <Navigate to="/aprender" replace /> },
];

/**
 * Raíz de todas las rutas: las pantallas y, encima de ellas, los avisos breves. Con la app por debajo
 * de la versión mínima (AD-36), «Actualiza LinguaPop» ocupa el lugar de cualquier pantalla, también
 * de las que van fuera del marco; si la mínima cambia en caliente, la pantalla cambia sin reiniciar.
 */
function Root() {
  const outdated = useOutdated();
  return (
    <>
      {outdated ? <UpdateRequired /> : <Outlet />}
      <Toaster />
    </>
  );
}

export const appRoutes: RouteObject[] = [{ element: <Root />, children: screens }];
