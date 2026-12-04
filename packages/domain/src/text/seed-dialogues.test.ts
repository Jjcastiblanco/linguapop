import { seedDialogues } from '@linguapop/content';
import { describe, expect, it } from 'vitest';
import texto from '../../fixtures/texto.json';
import { hintPhrase } from '../call';
import { matchesTurn } from './index';

// Los turnos del contenido semilla deben ser exactamente los que usó la versión heredada.
describe('turnos de Nova del contenido semilla frente a los casos de referencia', () => {
  it.each(texto.respuestasNova)('$tema, turno $turno: "$texto"', (c) => {
    const tema = seedDialogues.find((d) => d.title === c.tema);
    expect(tema, `tema ${c.tema}`).toBeDefined();
    const turno = tema!.turns[c.turno - 1]!;
    expect(turno.accepted).toEqual(c.giro.accepted);
    expect(turno.rejectWords).toEqual(c.giro.rejectWords);
    expect(turno.requiredPattern).toEqual(c.giro.requiredPattern);
    expect(matchesTurn(c.texto, turno)).toBe(c.esperado);
  });
});

// Temas de viaje (épica 15): la frase de la pista y respuestas naturales comunes deben valer.
describe('temas de viaje: aeropuerto y hotel', () => {
  const temas = ['t-aeropuerto-y-migracion', 't-hotel-y-alojamiento'] as const;
  const tema = (id: string) => seedDialogues.find((d) => d.id === id)!;

  it.each(temas)('%s: la frase de cada pista es aceptada en su turno', (id) => {
    for (const turno of tema(id).turns) {
      const frase = hintPhrase(turno.hint);
      expect(frase, turno.hint).not.toBe('');
      expect(matchesTurn(frase, turno), frase).toBe(true);
    }
  });

  // [índice del turno, respuesta natural]
  const naturales: Record<(typeof temas)[number], [number, string][]> = {
    't-aeropuerto-y-migracion': [
      [0, 'Sure, here it is.'],
      [1, 'No, just hand luggage.'],
      [2, "I'd like an aisle seat, please"],
      [3, 'Where is my gate?'],
      [4, "I'm here for business."],
      [5, 'Ten days'],
      [6, "I'm staying with my friends."],
      [7, 'No, nothing.'],
      [0, 'Here you go.'],
      [1, 'Nope.'],
    ],
    't-hotel-y-alojamiento': [
      [0, "Yes, it's under Smith."],
      [1, 'Just one night'],
      [2, "Here's my passport."],
      [3, 'What time is breakfast?'],
      [4, "The air conditioning doesn't work."],
      [5, 'Could you call a taxi, please?'],
      [6, "Yes, here's the key."],
      [7, 'It was wonderful, thanks!'],
      [3, "Where's the gym?"],
      [7, 'Amazing!'],
    ],
  };

  it.each(temas)('%s: acepta respuestas naturales comunes', (id) => {
    for (const [i, texto] of naturales[id]) {
      expect(matchesTurn(texto, tema(id).turns[i]!), `turno ${i + 1}: ${texto}`).toBe(true);
    }
  });

  // [índice del turno, respuesta equivocada o fuera de tema]
  const rechazadas: Record<(typeof temas)[number], [number, string][]> = {
    't-aeropuerto-y-migracion': [
      [0, 'No, I forgot it.'],
      [1, 'I like pizza.'],
      [2, 'I want a pizza, please.'],
      [3, 'Where is the pizza?'],
      [4, 'Sorry, I forgot.'],
      [5, 'Sorry, I forgot.'],
      [6, "I'm in a hurry."],
      [7, 'Yes, I have some cheese.'],
      [7, 'Just a moment.'],
    ],
    't-hotel-y-alojamiento': [
      [0, "No, I don't."],
      [1, 'Just a moment.'],
      [2, 'Just a moment.'],
      [3, 'I need a pizza.'],
      [3, 'Thank you, I like pizza.'],
      [4, "I'm in a hurry."],
      [5, 'Can you sing, please?'],
      [6, "No, I'm leaving tomorrow."],
      [7, 'It was terrible.'],
      [7, 'It was very bad.'],
    ],
  };

  it.each(temas)('%s: rechaza respuestas equivocadas o fuera de tema', (id) => {
    for (const [i, texto] of rechazadas[id]) {
      expect(matchesTurn(texto, tema(id).turns[i]!), `turno ${i + 1}: ${texto}`).toBe(false);
    }
  });
});
