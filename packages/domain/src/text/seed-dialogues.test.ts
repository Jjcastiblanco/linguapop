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

// Tema de rutinas (épica 15): las respuestas son personales, así que vale cualquier hora o actividad.
describe('tema de rutinas', () => {
  const tema = seedDialogues.find((d) => d.id === 't-rutina-diaria')!;
  const acepta = (i: number, texto: string) => matchesTurn(texto, tema.turns[i]!);

  it('está en la unidad Trabajo, después de hablar del trabajo', () => {
    const ids = seedDialogues.map((d) => d.id);
    expect(tema.unitId).toBe('u-trabajo');
    expect(ids.indexOf('t-rutina-diaria')).toBe(ids.indexOf('t-hablar-del-trabajo') + 1);
  });

  it('la frase de cada pista es aceptada en su turno', () => {
    for (const turno of tema.turns) {
      const frase = hintPhrase(turno.hint);
      expect(frase, turno.hint).not.toBe('');
      expect(matchesTurn(frase, turno), frase).toBe(true);
    }
  });

  it('los turnos con comodines sueltos exigen un patrón', () => {
    for (const turno of tema.turns) {
      if (turno.accepted.some((p) => p.includes('*'))) expect(turno.requiredPattern).toBeTruthy();
    }
  });

  it.each(['At seven.', 'I get up at 6:30.', 'Usually around eight.'])(
    'acepta la hora de levantarse en distintas formas: %s',
    (texto) => expect(acepta(0, texto)).toBe(true),
  );

  it.each(['Sorry, I forgot.', 'I like pizza.'])(
    'rechaza respuestas fuera de tema en el turno de la hora: %s',
    (texto) => expect(acepta(0, texto)).toBe(false),
  );

  it.each([
    [2, 'By bus.'],
    [2, 'I walk.'],
    [1, 'Coffee and toast.'],
  ] as const)('acepta respuestas cortas naturales (turno %i): %s', (i, texto) =>
    expect(acepta(i, texto)).toBe(true),
  );

  // [índice del turno, respuesta natural]
  const naturales: [number, string][] = [
    [0, 'I usually get up at 7 am.'],
    [0, "At six o'clock."],
    [0, 'I wake up at 5:45.'],
    [0, 'Very early.'],
    [1, "I don't eat breakfast."],
    [1, 'Usually eggs and arepa.'],
    [1, 'Just a coffee.'],
    [1, 'Cereal with milk.'],
    [2, 'I take the metro.'],
    [2, 'I usually drive.'],
    [2, 'I work from home.'],
    [2, 'On foot.'],
    [3, 'I study at the university.'],
    [3, 'I usually go to the gym.'],
    [3, "I'm at the office."],
    [3, 'I like to read in the afternoon.'],
    [4, 'I have dinner with my family.'],
    [4, 'I watch series on Netflix.'],
    [4, 'I do my homework.'],
    [5, 'Around eleven.'],
    [5, 'I usually go to bed at 10 pm.'],
    [5, 'At midnight.'],
    [5, 'Late.'],
    [6, 'I sleep a lot.'],
    [6, 'On Saturdays I play soccer.'],
    [6, 'I visit my parents.'],
    [6, 'I go to the park with my dog.'],
    [7, 'The morning.'],
    [7, 'I love the evening.'],
    [7, 'Dinner time.'],
    // Casos de la revisión de contenido.
    [0, 'At 7am.'],
    [0, '6:30'],
    [0, 'I usually get up early.'],
    [1, 'Hot chocolate.'],
    [1, 'Orange juice.'],
    [2, 'Bus.'],
    [2, 'My mom drives me.'],
    [3, 'I go to the park.'],
    [4, 'I go to bed.'],
    [4, 'Sleep.'],
    [5, 'I go to bed early.'],
    [5, 'At 11pm.'],
    [6, 'Family time.'],
    [7, 'Bedtime.'],
    [7, 'My free time.'],
    [0, 'At 7 am.'],
    [0, '7am'],
    [0, 'I get up at 7 am.'],
    [0, 'I have to get up at six.'],
    [5, 'I have to go to bed at ten.'],
    [1, "I don't eat anything."],
    [1, 'I never eat in the morning.'],
  ];

  it.each(naturales)('turno %i acepta: %s', (i, texto) => expect(acepta(i, texto)).toBe(true));

  // [índice del turno, respuesta equivocada o fuera de tema]
  const rechazadas: [number, string][] = [
    [0, 'I have a dog.'],
    [0, "I'm at home."],
    [1, 'Sorry, I forgot.'],
    [1, 'I go by bus.'],
    [2, 'Sorry, I forgot.'],
    [2, 'Coffee and toast.'],
    [3, 'Sorry, I forgot.'],
    [3, 'I like pizza.'],
    [4, 'Sorry, I forgot.'],
    [4, 'I am a teacher.'],
    [5, 'Sorry, I forgot.'],
    [5, 'I like pizza.'],
    [6, 'Sorry, I forgot.'],
    [6, 'I like pizza.'],
    [7, 'Sorry, I forgot.'],
    [7, 'I like pizza.'],
    [6, 'I go by bus.'],
    [0, 'I have two dogs.'],
    [0, 'I have 7 dogs.'],
    [0, 'I have seven dogs.'],
    [0, "I'm 25 years old."],
    [0, "I'm thirty."],
    [5, 'I have 7 dogs.'],
    [5, 'I have seven dogs.'],
    [5, "I'm 25 years old."],
    [5, "I'm thirty."],
    [2, "I'm not interested."],
    [3, 'I lost my phone.'],
    [4, 'I lost my phone.'],
    [6, 'I lost my phone.'],
  ];

  it.each(rechazadas)('turno %i rechaza: %s', (i, texto) => expect(acepta(i, texto)).toBe(false));
});
