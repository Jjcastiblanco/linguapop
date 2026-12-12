import { useEffect, useState } from 'react';
import { Outlet } from 'react-router';
import { useCurriculumFlag, useUi } from '../composition/context';
import { BottomNav } from './BottomNav';
import styles from './AppShell.module.css';
import { OfflineBanner } from '../ui/OfflineBanner';
import { UpdateBanner } from '../ui/UpdateBanner';
import { StreakRepairSheet } from './StreakRepairSheet';
import { TopBar } from './TopBar';

const prefersDark = () =>
  typeof window !== 'undefined' &&
  window.matchMedia?.('(prefers-color-scheme: dark)').matches === true;

/** ¿Hay que mostrar el tema oscuro? Con "auto" manda la preferencia del sistema. */
export function useDark(): boolean {
  const theme = useUi((s) => s.theme);
  const [system, setSystem] = useState(prefersDark);
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!query) return;
    const onChange = () => setSystem(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return theme === 'dark' || (theme === 'auto' && system);
}

/** Estructura común de las pantallas: barra superior, contenido y navegación inferior. */
export function AppShell() {
  const dark = useDark();
  const curriculum = useCurriculumFlag();
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  }, [dark]);

  return (
    <>
      {/* La barra y el banner sin conexión quedan fijos arriba juntos al desplazar. */}
      <div className={styles.top}>
        <TopBar dark={dark} />
        <OfflineBanner />
      </div>
      <main className={styles.content}>
        <Outlet />
      </main>
      <UpdateBanner />
      <BottomNav />
      {curriculum && <StreakRepairSheet />}
    </>
  );
}
