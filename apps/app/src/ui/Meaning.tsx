import { useId, useState, type ReactNode } from 'react';
import { useCurriculumFlag, useLesson } from '../composition/context';
import { t } from '../i18n';
import styles from './Meaning.module.css';

/** El chip «¿Qué quiere decir?»: dice siempre lo mismo en español, también con el modo inmersión. */
export function MeaningChip({
  open,
  onToggle,
  controls,
}: {
  open: boolean;
  onToggle: () => void;
  controls?: string;
}) {
  return (
    <button
      type="button"
      className={styles.chip}
      lang="es"
      aria-expanded={open}
      {...(open && controls ? { 'aria-controls': controls } : {})}
      onClick={onToggle}
    >
      {t('meaning.open')}
    </button>
  );
}

/** ¿Lleva chip esta sesión? Solo con el currículo nuevo, y nunca en la prueba de ubicación. */
export function useMeaningInLesson(): boolean {
  const curriculum = useCurriculumFlag();
  const placement = useLesson((s) => s.lesson?.config.mode === 'test');
  return curriculum && !placement;
}

/**
 * El español de un texto en inglés, a un toque: el chip lo abre debajo y otro toque lo oculta. Es
 * solo consulta: no registra nada. `children` es el español; quien lo usa decide si hace falta.
 */
export function Meaning({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <span className={styles.meaning}>
      <MeaningChip open={open} onToggle={() => setOpen((v) => !v)} controls={id} />
      {open && (
        <span id={id} className={styles.translation} lang="es" data-testid="meaning-es">
          {children}
        </span>
      )}
    </span>
  );
}
