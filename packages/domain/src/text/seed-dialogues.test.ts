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

// Tema «Como nativo» (épica 15): vale la expresión informal y también la estándar correcta.
describe('tema como nativo', () => {
  const tema = seedDialogues.find((d) => d.id === 't-como-nativo')!;
  const acepta = (i: number, texto: string) => matchesTurn(texto, tema.turns[i]!);

  it('está en la unidad Trabajo, después de la rutina diaria', () => {
    const ids = seedDialogues.map((d) => d.id);
    expect(tema.unitId).toBe('u-trabajo');
    expect(ids.indexOf('t-como-nativo')).toBe(ids.indexOf('t-rutina-diaria') + 1);
  });

  it('la frase de cada pista es aceptada en su turno y la pista la marca como informal', () => {
    for (const turno of tema.turns) {
      const frase = hintPhrase(turno.hint);
      expect(frase, turno.hint).not.toBe('');
      expect(matchesTurn(frase, turno), frase).toBe(true);
      expect(turno.hint).toContain('(informal)');
      expect(turno.en?.hint).toContain('(informal)');
    }
  });

  it('los turnos con comodines sueltos exigen un patrón', () => {
    for (const turno of tema.turns) {
      if (turno.accepted.some((p) => p.includes('*'))) expect(turno.requiredPattern).toBeTruthy();
    }
  });

  it.each([
    "I'm gonna hang out with friends.",
    "I'm going to see my friends.",
    'I wanna go to the beach.',
    'I want to visit my grandparents.',
  ])('el turno de planes acepta la forma informal y la estándar: %s', (texto) =>
    expect(acepta(2, texto)).toBe(true),
  );

  it.each(['Not much, you?', 'Nothing much.', "I'm good, thanks."])(
    'el saludo informal acepta: %s',
    (texto) => expect(acepta(0, texto)).toBe(true),
  );

  it.each([
    [2, 'I like pizza.'],
    [2, 'Sorry, I forgot.'],
    [3, 'I like pizza.'],
    [3, 'Sorry, I forgot.'],
    [4, 'I like pizza.'],
    [4, 'Sorry, I forgot.'],
  ] as const)('rechaza respuestas fuera de tema (turno %i): %s', (i, texto) =>
    expect(acepta(i, texto)).toBe(false),
  );

  // [índice del turno, respuesta natural, informal o estándar]
  const naturales: [number, string][] = [
    [0, "Hey! Not much. What's up with you?"],
    [0, 'Just chilling.'],
    [0, "I'm fine, thank you."],
    [1, 'Pretty good.'],
    [1, 'Not bad, thanks.'],
    [1, "It's going well, thank you."],
    [1, 'Kinda busy.'],
    [2, 'Not really.'],
    [2, "I'm gonna chill at home."],
    [2, 'Nothing much.'],
    [3, 'Sure!'],
    [3, "Yes, I'd love to."],
    [3, "Yeah, I'm in."],
    [3, 'Sounds great!'],
    [3, 'Why not?'],
    [4, "Sorry, I can't."],
    [4, 'Maybe next time.'],
    [4, "Thanks, but I'm busy on Sunday."],
    [4, 'I have plans with my family.'],
    [4, 'Sure, why not?'],
    [5, 'A little.'],
    [5, "Kind of, but I'm learning."],
    [5, "No, it's easy for me."],
    [5, 'Yes, it is very difficult.'],
    [6, 'I listen to music.'],
    [6, 'I usually watch Netflix.'],
    [6, 'I just relax.'],
    [6, 'I play video games.'],
    [7, 'See you later!'],
    [7, 'Bye!'],
    [7, 'Talk to you soon.'],
    [7, 'Sure, take care!'],
    // Casos de la revisión de contenido.
    [0, 'Just chillin.'],
    [0, 'Nada, you?'],
    [0, 'Not too bad.'],
    [1, 'Could be better.'],
    [1, 'Same as always.'],
    [2, "I'm visiting my family."],
    [2, 'Nah, nothing.'],
    [3, 'Totally!'],
    [4, "I'll be there."],
    [5, 'Sort of.'],
    [5, 'Phrasal verbs are the worst.'],
    [6, 'I go for a walk.'],
    [6, 'Take a nap.'],
    [7, 'Yep.'],
    [3, 'Sure, what time?'],
    [3, 'Yeah, what movie?'],
    [3, 'Sure, no problem!'],
    [3, "Yeah, I'm not busy."],
    [3, "No, I'm busy."],
    [3, "Sorry, I can't."],
    [3, "Sorry, I can't make it."],
    [4, "Sorry, I can't make it."],
    [4, "Sorry, I'm busy."],
    [4, 'Sure, what time?'],
  ];

  it.each(naturales)('turno %i acepta: %s', (i, texto) => expect(acepta(i, texto)).toBe(true));

  // [índice del turno, respuesta equivocada o fuera de tema]
  const rechazadas: [number, string][] = [
    [0, 'Sorry, I forgot.'],
    [0, 'I like pizza.'],
    [1, 'Sorry, I forgot.'],
    [1, 'I like pizza.'],
    [5, 'Sorry, I forgot.'],
    [5, 'I like pizza.'],
    [6, 'Sorry, I forgot.'],
    [6, 'I like pizza.'],
    [6, 'I lost my phone.'],
    [7, 'Sorry, I forgot.'],
    [7, 'I like pizza.'],
    // Casos de la revisión de contenido.
    [2, "I don't understand."],
    [4, "I don't understand."],
    [4, 'I have a dog.'],
    [5, "I don't understand."],
    [5, 'Not sure what you mean.'],
    [3, 'Okay, what does catch mean?'],
    [6, 'The cat is blue.'],
    [6, 'I have a dog.'],
    [0, "Hi, I don't understand."],
    [0, 'Hello, can you repeat that?'],
    [0, "I'm sorry, can you repeat?"],
    [3, 'Sorry, can you say that again?'],
    [3, "I don't understand."],
    [4, 'Sorry, can you say that again?'],
    [4, "I'm not sure what you mean."],
  ];

  it.each(rechazadas)('turno %i rechaza: %s', (i, texto) => expect(acepta(i, texto)).toBe(false));
});

// Tema «Conocer a alguien» (épica 15): amistad, cumplidos sobre cosas y aceptar un «no» sin insistir.
describe('tema conocer a alguien', () => {
  const tema = seedDialogues.find((d) => d.id === 't-conocer-a-alguien')!;
  const acepta = (i: number, texto: string) => matchesTurn(texto, tema.turns[i]!);

  it('está en la unidad Viajes, después de emergencias y salud', () => {
    const ids = seedDialogues.map((d) => d.id);
    expect(tema.unitId).toBe('u-viajes');
    expect(ids.indexOf('t-conocer-a-alguien')).toBe(ids.indexOf('t-emergencias-y-salud') + 1);
  });

  it('la frase de cada pista es aceptada en su turno', () => {
    for (const turno of tema.turns) {
      const frase = hintPhrase(turno.hint);
      expect(frase, turno.hint).not.toBe('');
      expect(matchesTurn(frase, turno), frase).toBe(true);
      expect(turno.en?.hint).toBeTruthy();
    }
  });

  it('los turnos con comodines exigen un patrón', () => {
    for (const turno of tema.turns) {
      if (turno.accepted.some((p) => p.includes('*'))) expect(turno.requiredPattern).toBeTruthy();
    }
  });

  // Matriz de la historia.
  it.each([
    [2, 'I like your jacket.'],
    [2, 'Your English is really good!'],
    [3, 'Do you want to get a coffee?'],
    [3, 'Wanna grab a coffee?'],
    [6, 'No problem!'],
    [6, "That's okay, maybe another time."],
  ] as const)('matriz: turno %i acepta «%s»', (i, texto) => expect(acepta(i, texto)).toBe(true));

  it.each([
    [6, 'Please, give it to me.'],
    [6, 'I like pizza.'],
  ] as const)('matriz: turno %i rechaza «%s»', (i, texto) => expect(acepta(i, texto)).toBe(false));

  // [índice del turno, respuesta natural]
  const naturales: [number, string][] = [
    [0, "Hi! I'm Ana."],
    [0, 'Sure! Nice to meet you, Nova.'],
    [0, 'Yes, go ahead.'],
    [0, 'Hello, my name is Carlos.'],
    [1, "I'm from Mexico."],
    [1, 'Colombia.'],
    [1, 'I live in Spain.'],
    [2, "Don't worry, you speak very well."],
    [2, 'I love your shoes!'],
    [2, 'Your accent is really nice.'],
    [2, 'Me too! Your English is great.'],
    [3, 'Would you like to get a coffee?'],
    [3, "Let's grab a coffee!"],
    [3, 'How about some ice cream?'],
    [4, 'Because I want to travel.'],
    [4, 'For my job.'],
    [4, 'I love music and movies in English.'],
    [5, 'Do you have Instagram?'],
    [5, "What's your TikTok?"],
    [5, "Let's keep in touch!"],
    [6, 'No worries!'],
    [6, 'Of course, I understand.'],
    [6, "It's totally fine."],
    [6, 'Okay, no problem.'],
    [7, 'Nice to meet you too! See you!'],
    [7, 'Sure, see you next week!'],
    [7, 'Bye, take care!'],
    // Casos de la revisión de contenido.
    [0, "Sure, I'm Ana."],
    [0, "It's free!"],
    [0, 'Please, sit down.'],
    [1, "I'm Colombian."],
    [1, "I'm from Colombia, and you?"],
    [2, "That's okay, we're learning together."],
    [2, 'Same here!'],
    [2, 'Mine neither!'],
    [3, 'Are you hungry?'],
    [5, "Me too! Let's follow each other."],
    [5, 'Can we connect on social media?'],
    [6, 'All right!'],
    [7, 'Absolutely!'],
    [7, 'I hope so!'],
  ];

  it.each(naturales)('turno %i acepta: %s', (i, texto) => expect(acepta(i, texto)).toBe(true));

  // [índice del turno, respuesta equivocada, fuera de tema, inapropiada o que insiste]
  const rechazadas: [number, string][] = [
    [0, 'Sorry, I forgot.'],
    [0, "No, it's not free."],
    [1, 'I like pizza.'],
    [1, 'Can you repeat that?'],
    // Cumplidos sobre el cuerpo o con coqueteo.
    [2, 'You are so beautiful.'],
    [2, 'I like your eyes.'],
    [2, 'Your body is nice.'],
    [2, "You're cute."],
    [2, 'Your English is bad.'],
    [2, "Sorry, I don't understand."],
    [3, 'Do you want to go on a date?'],
    [3, 'Do you want to come to my house?'],
    [3, 'I like pizza.'],
    [3, 'What does hurry mean?'],
    [4, 'Sorry, I forgot.'],
    [4, 'I lost my phone.'],
    [5, "What's your phone number?"],
    [5, 'Where do you live?'],
    [5, 'What school do you go to?'],
    [5, 'Me too!'],
    [5, 'I like pizza.'],
    // Insistir tras el «no» o pedir repetir.
    [6, 'Come on, please!'],
    [6, 'Why not?'],
    [6, 'But I really want it.'],
    [6, 'Okay, then give me your phone number.'],
    [6, 'Just tell me.'],
    [6, "I don't understand."],
    [6, 'Can you say that again?'],
    [6, 'What do you mean?'],
    [7, 'Sorry, I forgot.'],
    [7, 'I like pizza.'],
    // Casos de la revisión de contenido.
    [0, "I'm bored."],
    [0, "I'm sorry, what?"],
    [0, "No, it's taken."],
    [1, 'I live in a house near the school.'],
    [1, 'From my house.'],
    [2, 'Your skin is nice.'],
    [2, 'I like your hands.'],
    [2, 'Your dress looks nice on you.'],
    [2, "You're pretty."],
    [3, 'Do you want to go out with me?'],
    [3, 'Do you want to go to a bar?'],
    [3, 'Do you want to get in my car?'],
    [3, "Let's go somewhere private."],
    [3, 'Are you free tomorrow?'],
    [4, 'Because you are beautiful.'],
    [4, 'For my girlfriend.'],
    [4, 'I want to kiss you.'],
    [4, 'It is none of your business.'],
    [5, 'Do you have Snapchat? Send me pics.'],
    [6, "Okay, but what's your TikTok?"],
    [6, 'Sure, but can I have your Snapchat?'],
    [6, 'Okay, can I follow you anyway?'],
    [6, "Okay, I'll find you anyway."],
    [6, 'Okay, where do you live?'],
    [6, 'Okay, you are boring.'],
    [6, 'Okay whatever.'],
    [7, "I don't want to see you."],
    [7, 'Sure, see you at my house.'],
    [7, "Okay, I'll wait for you outside."],
    [7, 'Yes, give me your Instagram then.'],
    [7, 'See you, beautiful.'],
    [7, 'Bye, cutie!'],
  ];

  it.each(rechazadas)('turno %i rechaza: %s', (i, texto) => expect(acepta(i, texto)).toBe(false));

  // Enmienda de la revisión 1: lista blanca en los turnos sensibles (0, 2, 3, 4, 6 y 7).
  it.each([
    [2, 'Your English is pretty good!'],
    [3, 'Do you want to grab a coffee tomorrow?'],
    [3, "Let's go out for a coffee."],
    [6, 'Maybe later!'],
    [7, "I'd love to!"],
    // Muestra de cada categoría de la lista blanca.
    [2, 'I like your backpack.'],
    [2, 'Your pronunciation is very clear.'],
    [2, "You're doing great!"],
    [2, "It's okay, everyone makes mistakes."],
    [3, 'Would you like some tea?'],
    [3, 'How about something to eat?'],
    [3, 'Do you wanna grab a hot chocolate?'],
    [4, 'For my future career.'],
    [4, 'Because I love English.'],
    [4, 'To talk with people from other countries.'],
    [4, 'I want to study in Canada.'],
    [6, "That's fine."],
    [6, 'Sure, no problem.'],
    [6, 'I understand.'],
    [6, "Don't worry."],
    [7, 'See you there!'],
    [7, 'See you next time!'],
    [7, 'Yes!'],
  ] as const)('lista blanca: turno %i acepta «%s»', (i, texto) =>
    expect(acepta(i, texto)).toBe(true),
  );

  it.each([
    [0, 'Call me 3001234567.'],
    [0, "Hi, I'm Ana, my number is 300 123 4567."],
    [2, 'Nice ass.'],
    [2, 'I like your boobs.'],
    [2, 'I love you.'],
    [2, 'Your English is not good.'],
    [3, "I don't like coffee."],
    [3, 'Do you want to get a drink?'],
    [3, 'Do you want to go out with me for a coffee?'],
    [3, 'Do you want to get a coffee tonight?'],
    [4, 'Because I love you.'],
    [4, 'I want to marry you.'],
    [4, 'Because I like you.'],
    [6, 'Okay, can I add you?'],
    [6, "That's not okay."],
    [6, 'Are you sure?'],
    [6, 'Not cool.'],
    [6, 'Okay, share your handle.'],
    [6, "Okay, what's your X?"],
    [7, 'See you, sexy.'],
    [7, 'See you tonight.'],
    [7, 'Bye, sweetheart!'],
    [7, 'See you in my dreams.'],
    [7, 'I love you.'],
    [7, 'Sure, add me on TikTok.'],
  ] as const)('lista blanca: turno %i rechaza «%s»', (i, texto) =>
    expect(acepta(i, texto)).toBe(false),
  );

  // Segunda revisión de contenido sobre la lista blanca.
  it.each([
    [0, "Hi Nova, I'm Ana."],
    [1, 'Mexico, and you?'],
    [1, 'I was born in Chile but I live in Spain.'],
    [2, "Don't worry, I'm learning too!"],
    [2, "Don't worry, mine isn't perfect either."],
    [2, 'Nobody is perfect.'],
    [2, 'Cool glasses!'],
    [3, "I'd like to get a coffee with you."],
    [3, 'Can we get a coffee?'],
    [3, 'Are you free for a coffee?'],
    [3, 'Do you want to have lunch?'],
    [4, 'To understand movies.'],
    [4, 'I want to be a doctor.'],
    [4, 'Because I want to make friends.'],
    [5, "Me too, let's meet again! Can I follow you on Instagram?"],
    [6, 'No worries at all!'],
    [6, "Don't worry about it."],
    [6, 'Thank you for telling me.'],
    [6, "That's fine with me."],
    [7, "Yes, I'll be there."],
    [7, 'Absolutely! It was a pleasure.'],
    [7, 'Yeah, see you around!'],
    [6, 'Okay.'],
    [6, 'Sure.'],
    [6, 'Oh, okay!'],
  ] as const)('revisión 2: turno %i acepta «%s»', (i, texto) =>
    expect(acepta(i, texto)).toBe(true),
  );

  it.each([
    [0, 'Hi Nova, you are pretty.'],
    [0, 'Hi Nova, I love you.'],
    [0, 'Yes, sit on my lap.'],
    [0, 'Hi Nova, do you want to come to my room?'],
    [0, "Hey Nova, you're ugly."],
    [0, 'Hi Nova, follow me on Instagram.'],
    [0, "Hello, I'm Ana, text me."],
    [0, 'I am twelve years old.'],
    [1, "I'm from Colombia, and you are pretty."],
    [1, 'I live in Bogota, Calle 45 # 12-30.'],
    [1, "I'm from Colombia, I'm 13 years old."],
    [1, 'Are you from heaven?'],
    [2, 'Your English is really not good.'],
    [3, 'You are hot, would you like a coffee?'],
    [3, 'Do you want to eat me?'],
    [3, 'Would you like to have me for dessert?'],
    [3, 'Are you hungry for me?'],
    [4, 'Because I want to make love.'],
    [5, "Can I follow you on Instagram? You're pretty."],
    [5, 'Do you have Instagram? I want to see you naked.'],
    [5, "Do you have Snapchat? Let's meet in secret."],
    [5, 'Can I add you on Instagram? 3001234567'],
    [5, "Add me on Instagram, I'm 12."],
    [6, 'Okay, not cool.'],
    [6, 'Okay, are you sure?'],
    [7, 'See you, lovely.'],
    [7, 'Bye love.'],
    [7, 'I would love to have you.'],
    [7, 'Take care of me.'],
    [7, 'Can I see you tomorrow?'],
    [7, 'Can I see you again?'],
  ] as const)('revisión 2: turno %i rechaza «%s»', (i, texto) =>
    expect(acepta(i, texto)).toBe(false),
  );

  it.each([
    [2, 'Your English is pretty good!'],
    [2, "Don't worry, mine isn't perfect either."],
    [1, "I'm from Colombia."],
    [7, 'Sure, see you there!'],
    [6, 'I see.'],
  ] as const)('revisión 3: turno %i acepta «%s»', (i, texto) =>
    expect(acepta(i, texto)).toBe(true),
  );

  it.each([
    [2, "You're pretty, don't worry!"],
    [2, 'I like your style, you are so pretty'],
    [2, 'You are so pretty and nice too'],
    [2, 'Your English is not perfect.'],
    [0, "It's not free."],
    [0, "Hi, I'm Ana, I'm thirteen."],
    [1, "I'm from Colombia, I'm twelve."],
    [7, "I won't be there."],
    [7, 'Not sure.'],
    [6, 'I see you.'],
  ] as const)('revisión 3: turno %i rechaza «%s»', (i, texto) =>
    expect(acepta(i, texto)).toBe(false),
  );
});
