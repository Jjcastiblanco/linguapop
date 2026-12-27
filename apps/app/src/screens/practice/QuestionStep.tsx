import type { QuestionText } from '@linguapop/content';
import { useCurriculumFlag } from '../../composition/context';
import { interfaceLanguage, localized, t, type TextKey } from '../../i18n';
import { Meaning } from '../../ui/Meaning';
import styles from './ReadingScreen.module.css';

/** Una pregunta de comprensión con sus opciones, el resultado y «Siguiente»: lecturas, clips y videos. */
export function QuestionStep({
  question,
  picked,
  onPick,
  missKey,
  last,
  onNext,
}: {
  question: QuestionText;
  /** La opción elegida, o `null` si aún no se responde. */
  picked: number | null;
  onPick: (optionIndex: number) => void;
  /** Texto al fallar; recibe `answer`. */
  missKey: TextKey;
  last: boolean;
  onNext: () => void;
}) {
  const curriculum = useCurriculumFlag();
  const optionText = (i: number) => localized(question.options[i] ?? '', question.en?.options?.[i]);

  return (
    <>
      <p className={styles.prompt}>{localized(question.prompt, question.en?.prompt)}</p>
      {curriculum && interfaceLanguage() === 'en' && question.en && (
        <Meaning>
          {question.prompt}
          {question.en.options && ` ${question.options.join(' · ')}`}
        </Meaning>
      )}
      <div className={styles.options}>
        {question.options.map((option, i) => (
          <button
            key={option}
            type="button"
            className={`${styles.option} ${picked !== null && i === question.answerIndex ? styles.good : ''} ${picked === i && i !== question.answerIndex ? styles.miss : ''}`}
            disabled={picked !== null}
            onClick={() => onPick(i)}
          >
            {optionText(i)}
          </button>
        ))}
      </div>
      {picked !== null && (
        <>
          <div className={styles.feedback} role="status">
            {picked === question.answerIndex
              ? t('practice.read.good')
              : t(missKey, { answer: optionText(question.answerIndex) })}
          </div>
          <button type="button" className={styles.action} onClick={onNext}>
            {t(last ? 'practice.read.finish' : 'practice.read.next')}
          </button>
        </>
      )}
    </>
  );
}
