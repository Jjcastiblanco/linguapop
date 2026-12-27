import { useLocation, useNavigate } from 'react-router';
import { t } from '../../i18n';
import { LEGAL_UPDATED, privacyPolicy, termsOfService, type LegalDocument } from './legal-content';
import styles from './LegalScreen.module.css';

const DOCUMENTS: Record<'privacy' | 'terms', LegalDocument> = {
  privacy: privacyPolicy,
  terms: termsOfService,
};

/** Las direcciones `https://` de un párrafo, como enlaces que abren fuera de la app. */
const withLinks = (paragraph: string) =>
  paragraph.split(/(https:\/\/[^\s)]+)/).map((part, i) =>
    i % 2 ? (
      <a key={i} href={part} target="_blank" rel="noreferrer">
        {part}
      </a>
    ) : (
      part
    ),
  );

/**
 * Política de privacidad o condiciones de uso, a pantalla completa. Son públicas: se abren sin
 * cuenta y por enlace directo (la pantalla de consentimiento de Google enlaza aquí). Cerrar vuelve
 * atrás; si se entró directo, sin historial dentro de la app, lleva a Aprender.
 */
export function LegalScreen({
  doc,
  onClose,
}: {
  doc: 'privacy' | 'terms';
  /** Si otra pantalla la abre encima de sí misma, qué hacer al cerrar en vez de navegar. */
  onClose?: () => void;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const { title, intro, sections } = DOCUMENTS[doc];

  const close = () => {
    if (onClose) return onClose();
    if (location.key === 'default') navigate('/aprender', { replace: true });
    else navigate(-1);
  };

  return (
    <div className={styles.screen}>
      <div className={styles.header}>
        <button
          type="button"
          className={styles.close}
          aria-label={t('legal.close')}
          onClick={close}
        >
          ✕
        </button>
        <span className={styles.label}>
          {t(doc === 'privacy' ? 'legal.privacy' : 'legal.terms')}
        </span>
      </div>
      <article className={styles.body} lang="es">
        <h1>{title}</h1>
        <p>{intro}</p>
        {sections.map((section) => (
          <section key={section.heading}>
            <h2>{section.heading}</h2>
            {section.paragraphs.map((paragraph) => (
              <p key={paragraph}>{withLinks(paragraph)}</p>
            ))}
          </section>
        ))}
        <p className={styles.updated}>{t('legal.updated', { date: LEGAL_UPDATED })}</p>
      </article>
    </div>
  );
}
