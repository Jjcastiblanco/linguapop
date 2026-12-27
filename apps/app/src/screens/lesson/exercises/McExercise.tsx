import { shuffle } from '@linguapop/domain';
import type { ExerciseOf } from '@linguapop/domain';
import { useMemo, useState } from 'react';
import { useServices } from '../../../composition/context';
import { interfaceLanguage, localized, t } from '../../../i18n';
import { HeardLine, heardLabel } from '../../../ui/HeardLine';
import { Meaning, useMeaningInLesson } from '../../../ui/Meaning';
import styles from './Exercise.module.css';
import type { ExerciseProps } from './types';

/** Elegir la traducción: las opciones se mezclan una vez por ejercicio y se comparan por su posición original. */
export function McExercise({ exercise, locked, onAnswer }: ExerciseProps<ExerciseOf<'mc'>>) {
  const { composition } = useServices();
  const options = useMemo(
    () =>
      shuffle(
        exercise.options.map((o, index) => ({ ...o, index })),
        composition.random,
      ),
    // Se mezcla una sola vez por ejercicio: el contenedor lo vuelve a montar con cada ejercicio nuevo.
    [exercise.id],
  );
  const [selected, setSelected] = useState<number | null>(null);
  // La lógica lee el enunciado en español, el canónico; el inglés solo se muestra.
  const saysEnglish = exercise.prompt.includes('Cómo se dice');
  const prompt = localized(exercise.prompt, exercise.promptEn);

  // El español del enunciado y sus opciones no da la respuesta; el de la línea citada sí, así que
  // espera a que se responda.
  const withChip = useMeaningInLesson();
  const inEnglish = interfaceLanguage() === 'en' && exercise.promptEn !== undefined;
  // También es la clave del chip: al sumarse la cita, vuelve a empezar cerrado.
  const quoteEs = locked ? (exercise.quoteEs ?? exercise.heard?.es) : undefined;
  const quoteKey = exercise.heard ? heardLabel(exercise.id) : 'practice.read.quote';
  const spanish = [
    quoteEs ? t(quoteKey, { line: quoteEs }, 'es') : null,
    inEnglish ? exercise.prompt : null,
    inEnglish && options.some((o) => o.textEn) ? options.map((o) => o.text).join(' · ') : null,
  ].filter((n): n is string => n !== null);

  const choose = (index: number, text: string) => {
    if (locked) return;
    setSelected(index);
    onAnswer({ type: 'mc', optionIndex: index });
    composition.sound.play('click');
    if (saysEnglish) void composition.speech.speak(text);
  };

  return (
    <>
      <p className={styles.prompt}>
        {exercise.quote
          ? `${t('practice.read.quote', { line: exercise.quote })} ${prompt}`
          : prompt}
      </p>
      {exercise.heard && (
        <HeardLine heard={exercise.heard} label={heardLabel(exercise.id)} reveal={locked} />
      )}
      {withChip && spanish.length > 0 && <Meaning key={quoteEs}>{spanish.join(' ')}</Meaning>}
      <div className={styles.options}>
        {options.map((o) => {
          const state = !locked
            ? o.index === selected
              ? styles.selected
              : ''
            : o.index === exercise.answerIndex
              ? styles.good
              : o.index === selected
                ? styles.bad
                : '';
          return (
            <button
              key={o.index}
              type="button"
              className={`${styles.option} ${state}`}
              aria-pressed={o.index === selected}
              disabled={locked}
              onClick={() => choose(o.index, o.text)}
            >
              <span className={styles.emoji} aria-hidden="true">
                {o.emoji}
              </span>
              {localized(o.text, o.textEn)}
            </button>
          );
        })}
      </div>
    </>
  );
}
