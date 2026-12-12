import { Link, useLocation } from 'react-router';
import { t, type TextKey } from '../i18n';
import styles from './BottomNav.module.css';

const TABS: ReadonlyArray<{ to: string; icon: string; label: TextKey; also?: string }> = [
  // El mundo de un nivel (`/mundo/...`) vive dentro de Aprender.
  { to: '/aprender', icon: '🏠', label: 'nav.learn', also: '/mundo' },
  { to: '/practicar', icon: '🎯', label: 'nav.practice' },
  { to: '/ligas', icon: '🏆', label: 'nav.leagues' },
  { to: '/perfil', icon: '👤', label: 'nav.profile' },
];

/** Navegación inferior: Aprender, Practicar, Ligas y Perfil. */
export function BottomNav() {
  const { pathname } = useLocation();
  const within = (base: string) => pathname === base || pathname.startsWith(`${base}/`);
  return (
    <nav className={styles.nav} aria-label={t('nav.label')}>
      {TABS.map((tab) => {
        const active = within(tab.to) || (tab.also !== undefined && within(tab.also));
        return (
          <Link
            key={tab.to}
            to={tab.to}
            className={`${styles.item} ${active ? styles.active : ''}`}
            aria-current={active ? 'page' : undefined}
          >
            <span className={styles.icon} aria-hidden="true">
              {tab.icon}
            </span>
            {t(tab.label)}
          </Link>
        );
      })}
    </nav>
  );
}
