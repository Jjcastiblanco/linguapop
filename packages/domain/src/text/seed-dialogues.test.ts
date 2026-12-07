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
describe('temas de viaje', () => {
  const temas = [
    't-aeropuerto-y-migracion',
    't-hotel-y-alojamiento',
    't-direcciones-y-transporte',
    't-emergencias-y-salud',
  ] as const;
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
    't-direcciones-y-transporte': [
      [0, "Yes, I'm lost. Where is the station?"],
      [1, 'Okay, got it. Thanks!'],
      [2, "I'm going to the museum."],
      [3, 'A day pass, please.'],
      [4, 'Where is the bus stop?'],
      [5, 'Can you take me to the airport, please?'],
      [6, 'Can I pay by card?'],
      [7, 'Thanks, you too!'],
      [1, 'Could you say that again?'],
      [1, 'All right, thanks!'],
      [1, 'Right, got it.'],
      [4, 'Can I use my day pass?'],
      [4, 'Thank you.'],
    ],
    't-emergencias-y-salud': [
      [0, "I don't feel well."],
      [1, 'My stomach hurts.'],
      [1, 'I cut my finger.'],
      [1, "I think I'm allergic to something."],
      [2, 'For two days.'],
      [3, "I'm allergic to penicillin."],
      [4, 'Thank you very much.'],
      [5, 'Someone stole my wallet.'],
      [6, 'On the bus, I think.'],
      [7, 'Thank you for your help.'],
      [0, "I'm lost."],
      [2, 'For a week.'],
      [3, 'Yes.'],
      [5, "I can't find my passport."],
      [0, 'I have a fever.'],
      [0, 'I have a cold.'],
      [0, 'I have an allergy.'],
      [2, 'Several weeks.'],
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
    't-direcciones-y-transporte': [
      [0, 'No, thank you.'],
      [0, 'Sorry, I forgot.'],
      [1, 'Sorry, I forgot.'],
      [1, 'Turn right at the bank.'],
      [2, 'Sorry, I forgot.'],
      [2, 'I like pizza, please.'],
      [3, 'Sorry, I forgot.'],
      [3, 'I lost my ticket.'],
      [4, 'Sorry, I forgot.'],
      [5, 'Sorry, I forgot.'],
      [5, 'I want pizza, please.'],
      [4, 'No, I forgot.'],
      [6, "No, that's too expensive."],
      [7, 'Sorry, I forgot.'],
    ],
    't-emergencias-y-salud': [
      [0, "I'm fine, thanks."],
      [0, 'I feel great.'],
      [0, "No, I'm fine."],
      [0, "I'm not hungry."],
      [2, 'Have a nice day.'],
      [0, 'Sorry, I forgot.'],
      [1, 'Sorry, I forgot.'],
      [1, 'I have a dog.'],
      [2, 'Sorry, I forgot.'],
      [3, 'Sorry, I forgot.'],
      [4, 'Sorry, I forgot.'],
      [5, 'Sorry, I forgot.'],
      [5, "I'm not lost."],
      [6, 'Sorry, I forgot.'],
      [7, 'Sorry, I forgot.'],
    ],
  };

  it.each(temas)('%s: rechaza respuestas equivocadas o fuera de tema', (id) => {
    for (const [i, texto] of rechazadas[id]) {
      expect(matchesTurn(texto, tema(id).turns[i]!), `turno ${i + 1}: ${texto}`).toBe(false);
    }
  });

  // El turno de duración de aeropuerto (turno 6) y hotel (turno 2) no acepta cualquier frase con «a».
  const duracion = [
    ['t-aeropuerto-y-migracion', 5],
    ['t-hotel-y-alojamiento', 1],
  ] as const;

  it.each(duracion)('%s: el turno de duración acepta duraciones', (id, i) => {
    for (const texto of ['For two weeks.', 'A week.', 'A weekend.', 'Three nights.']) {
      expect(matchesTurn(texto, tema(id).turns[i]!), texto).toBe(true);
    }
  });

  it('t-aeropuerto-y-migracion: el turno de duración sigue aceptando «a month»', () => {
    expect(matchesTurn('A month.', tema('t-aeropuerto-y-migracion').turns[5]!)).toBe(true);
  });

  it.each(duracion)('%s: el turno de duración rechaza frases sin relación', (id, i) => {
    for (const texto of ['I am a student.', 'A coffee, please.']) {
      expect(matchesTurn(texto, tema(id).turns[i]!), texto).toBe(false);
    }
  });
});
