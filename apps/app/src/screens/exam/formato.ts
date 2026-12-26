import { interfaceLanguage } from '../../i18n';

/** Hora local de un instante ISO («12:00 a. m.»), en la zona del progreso; `null` si no es una fecha. */
export function formatTime(iso: string, timeZone: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const locale = interfaceLanguage() === 'en' ? 'en-US' : 'es-CO';
  try {
    return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', timeZone }).format(
      date,
    );
  } catch {
    return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(date);
  }
}

/** Segundos como `0:07`. */
export const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
