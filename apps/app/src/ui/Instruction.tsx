import { useState } from 'react';
import { useCurriculumFlag, useServices } from '../composition/context';
import { instructionsInEnglish, type InstructionKey } from '../i18n/en';
import { interfaceLanguage, t } from '../i18n';
import styles from './Instruction.module.css';
import { Meaning, useMeaningInLesson } from './Meaning';

/**
 * Instrucción de un ejercicio: en español en la unidad 1 y en inglés después, con un botón «ES»
 * que enseña la traducción al español a un toque. Con el currículo nuevo ese botón es el chip
 * «¿Qué quiere decir?», que no sale en la prueba de ubicación.
 */
export function Instruction({ k, exerciseId }: { k: InstructionKey; exerciseId: string }) {
  const { composition } = useServices();
  const [shown, setShown] = useState(false);
  const curriculum = useCurriculumFlag();
  const withChip = useMeaningInLesson();
  // Con el modo inmersión toda la interfaz está en inglés; si no, depende de la unidad.
  if (
    interfaceLanguage() !== 'en' &&
    !instructionsInEnglish(composition.course.units, exerciseId)
  ) {
    return <>{t(k)}</>;
  }
  if (curriculum) {
    return (
      <>
        <span lang="en">{t(k, {}, 'en')}</span>
        {withChip && <Meaning>{t(k, {}, 'es')}</Meaning>}
      </>
    );
  }
  return (
    <>
      <span lang="en">{t(k, {}, 'en')}</span>{' '}
      <button
        type="button"
        className={styles.es}
        aria-label={t('instruction.translate')}
        title={t('instruction.translate')}
        aria-pressed={shown}
        onClick={() => setShown((v) => !v)}
      >
        ES
      </button>
      {shown && (
        <span className={styles.translation} lang="es" data-testid="instruction-es">
          {t(k, {}, 'es')}
        </span>
      )}
    </>
  );
}
