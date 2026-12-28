import { seedUnits, type Exercise } from '@linguapop/content';
import { describe, expect, it } from 'vitest';
import type { Answer, ExerciseOf } from './answer';
import { checkAnswer, speakRetryOf, correctAnswerOf, isCorrectPair } from './check';

const mc: ExerciseOf<'mc'> = {
  id: 'u-demo-e01',
  type: 'mc',
  prompt: '¿Cómo se dice "Hola"?',
  options: [
    { emoji: '🌙', text: 'Good night' },
    { emoji: '👋', text: 'Hello' },
    { emoji: '😔', text: 'Sorry' },
  ],
  answerIndex: 1,
};
const order: ExerciseOf<'order'> = {
  id: 'u-demo-e02',
  type: 'order',
  es: 'Me llamo Ana',
  en: 'My name is Ana',
  extraWords: ['am', 'the'],
};
const write: ExerciseOf<'write'> = {
  id: 'u-demo-e03',
  type: 'write',
  es: 'Mucho gusto',
  en: 'Nice to meet you',
  alternatives: ['Pleased to meet you'],
};
const match: ExerciseOf<'match'> = {
  id: 'u-demo-e04',
  type: 'match',
  pairs: [
    { es: 'Hola', en: 'Hello' },
    { es: 'Adiós', en: 'Goodbye' },
    { es: 'Gracias', en: 'Thank you' },
  ],
};
const listen: ExerciseOf<'listen'> = {
  id: 'u-demo-e05',
  type: 'listen',
  en: 'Good afternoon',
  es: 'Buenas tardes',
};
const speak: ExerciseOf<'speak'> = {
  id: 'u-demo-e06',
  type: 'speak',
  en: 'I am fine, thank you',
  es: 'Estoy bien, gracias',
};

describe('elegir (mc)', () => {
  it('acierta con la opción correcta del contenido', () => {
    expect(checkAnswer(mc, { type: 'mc', optionIndex: 1 })).toEqual({
      ok: true,
      correctAnswer: 'Hello',
    });
  });

  it('falla con otra opción o con un índice fuera de rango', () => {
    expect(checkAnswer(mc, { type: 'mc', optionIndex: 0 }).ok).toBe(false);
    expect(checkAnswer(mc, { type: 'mc', optionIndex: 9 }).ok).toBe(false);
    expect(checkAnswer(mc, { type: 'mc', optionIndex: -1 }).ok).toBe(false);
  });

  it('al fallar informa la respuesta correcta', () => {
    expect(checkAnswer(mc, { type: 'mc', optionIndex: 2 }).correctAnswer).toBe('Hello');
  });
});

describe('ordenar (order)', () => {
  it('acierta con las palabras en orden, sin importar mayúsculas ni puntuación', () => {
    expect(checkAnswer(order, { type: 'order', words: ['My', 'name', 'is', 'Ana'] }).ok).toBe(true);
    expect(checkAnswer(order, { type: 'order', words: ['my', 'name', 'is', 'ana.'] }).ok).toBe(
      true,
    );
  });

  it('falla con otro orden, con palabras de sobra o de menos', () => {
    expect(checkAnswer(order, { type: 'order', words: ['name', 'My', 'is', 'Ana'] }).ok).toBe(
      false,
    );
    expect(checkAnswer(order, { type: 'order', words: ['My', 'name', 'am', 'is', 'Ana'] }).ok).toBe(
      false,
    );
    expect(checkAnswer(order, { type: 'order', words: ['My', 'name', 'is'] }).ok).toBe(false);
    expect(checkAnswer(order, { type: 'order', words: [] }).ok).toBe(false);
  });
});

describe('escribir (write)', () => {
  it('acierta con la respuesta, sus alternativas, otra capitalización y contracciones', () => {
    expect(checkAnswer(write, { type: 'write', text: 'Nice to meet you' }).ok).toBe(true);
    expect(checkAnswer(write, { type: 'write', text: 'pleased to meet you!' }).ok).toBe(true);
    expect(checkAnswer(write, { type: 'write', text: '  NICE   TO MEET YOU. ' }).ok).toBe(true);
    const contraccion: ExerciseOf<'write'> = {
      ...write,
      en: 'What is your name',
      alternatives: [],
    };
    expect(checkAnswer(contraccion, { type: 'write', text: "What's your name?" }).ok).toBe(true);
  });

  it('acierta exacto sin marcar errata', () => {
    expect(checkAnswer(write, { type: 'write', text: 'Nice to meet you' }).typo).toBeUndefined();
  });

  it('tolera una errata de una letra en respuestas de más de 5 letras', () => {
    const r = checkAnswer(write, { type: 'write', text: 'Nice to meat you' });
    expect(r).toMatchObject({ ok: true, typo: true, correctAnswer: 'Nice to meet you' });
    expect(checkAnswer(write, { type: 'write', text: 'Pleasd to meet you' })).toMatchObject({
      ok: true,
      typo: true,
    });
  });

  it('no acepta cambiar una palabra corta por otra, aunque sea una sola letra', () => {
    const pronombre: ExerciseOf<'write'> = { ...write, en: 'he is happy', alternatives: [] };
    expect(checkAnswer(pronombre, { type: 'write', text: 'she is happy' }).ok).toBe(false);
    const gato: ExerciseOf<'write'> = { ...write, en: 'I have a cat', alternatives: [] };
    expect(checkAnswer(gato, { type: 'write', text: 'I have a car' }).ok).toBe(false);
    expect(checkAnswer(write, { type: 'write', text: 'Nice to meet yu' }).ok).toBe(false);
  });

  it('tolera un espacio omitido o de más', () => {
    expect(checkAnswer(write, { type: 'write', text: 'Nice tomeet you' })).toMatchObject({
      ok: true,
      typo: true,
    });
    expect(checkAnswer(write, { type: 'write', text: 'Nice to me et you' })).toMatchObject({
      ok: true,
      typo: true,
    });
  });

  it('no tolera dos errores ni erratas en respuestas cortas', () => {
    expect(checkAnswer(write, { type: 'write', text: 'Nice to meat yo' }).ok).toBe(false);
    const corta: ExerciseOf<'write'> = { ...write, en: 'Boss', alternatives: [] };
    expect(checkAnswer(corta, { type: 'write', text: 'Bos' }).ok).toBe(false); // menos de 6 letras: sin tolerancia
    expect(checkAnswer(corta, { type: 'write', text: 'Boss' }).ok).toBe(true);
    const justa: ExerciseOf<'write'> = { ...write, en: 'My boss', alternatives: [] };
    expect(checkAnswer(justa, { type: 'write', text: 'My bos' })).toMatchObject({
      ok: true,
      typo: true,
    }); // 6 letras: ya se tolera
  });

  it('falla con respuestas distintas o vacías', () => {
    expect(checkAnswer(write, { type: 'write', text: 'Good morning' }).ok).toBe(false);
    expect(checkAnswer(write, { type: 'write', text: '' }).ok).toBe(false);
  });
});

describe('emparejar (match)', () => {
  it('acierta con hasta 2 intentos fallidos y falla con 3', () => {
    for (const mistakes of [0, 1, 2])
      expect(checkAnswer(match, { type: 'match', mistakes }).ok).toBe(true);
    expect(checkAnswer(match, { type: 'match', mistakes: 3 }).ok).toBe(false);
  });

  it('informa los intentos fallidos y la solución completa', () => {
    expect(checkAnswer(match, { type: 'match', mistakes: 0 })).toEqual({
      ok: true,
      correctAnswer: 'Hola = Hello · Adiós = Goodbye · Gracias = Thank you',
    });
    expect(checkAnswer(match, { type: 'match', mistakes: 2 }).mistakes).toBe(2);
  });

  it('valida cada pareja', () => {
    expect(isCorrectPair(match, 'Hola', 'Hello')).toBe(true);
    expect(isCorrectPair(match, 'Hola', 'Goodbye')).toBe(false);
    expect(isCorrectPair(match, 'Nada', 'Hello')).toBe(false);
  });
});

describe('escuchar (listen)', () => {
  it('acierta con la frase, con una errata de una letra, y siempre trae la traducción', () => {
    expect(checkAnswer(listen, { type: 'listen', text: 'good afternoon' })).toMatchObject({
      ok: true,
      translation: 'Buenas tardes',
    });
    expect(checkAnswer(listen, { type: 'listen', text: 'Good afternon' })).toMatchObject({
      ok: true,
      typo: true,
    });
  });

  it('falla con otra frase y aun así trae la traducción', () => {
    expect(checkAnswer(listen, { type: 'listen', text: 'Good evening' })).toMatchObject({
      ok: false,
      correctAnswer: 'Good afternoon',
      translation: 'Buenas tardes',
    });
  });
});

describe('nombres propios con otra letra doble', () => {
  const dictado = (en: string): ExerciseOf<'listen'> => ({ ...listen, en });
  const oido = (en: string, text: string) => checkAnswer(dictado(en), { type: 'listen', text });

  it('se aceptan y muestran cómo se escriben', () => {
    for (const [en, text] of [
      ["I'm Ana", "i'm anna"],
      ["She's Ana", 'she is anna'],
      ['Is she Ana?', 'is she anna'],
    ] as const)
      expect(oido(en, text)).toMatchObject({ ok: true, typo: true, correctAnswer: en });
    const escrita = { ...write, en: 'My name is Ana', alternatives: [] };
    expect(checkAnswer(escrita, { type: 'write', text: 'My name is Anna' }).ok).toBe(true);
    const dicha = { ...speak, en: "I'm Ana" };
    expect(checkAnswer(dicha, { type: 'speak-typed', text: "I'm Anna" }).ok).toBe(true);
  });

  it('no perdonan otro nombre, otra palabra ni una letra doble fuera del nombre', () => {
    expect(oido("I'm Ana", "I'm Eva").ok).toBe(false);
    expect(oido("She's Ana", "He's Anna").ok).toBe(false);
    expect(oido('I go to Lima', 'I go too Lima').ok).toBe(false);
  });
});

describe('hablar (speak)', () => {
  it('acierta si alguna alternativa se parece lo bastante y informa el porcentaje', () => {
    const r = checkAnswer(speak, { type: 'speak', heard: ['I am fine thank you'] });
    expect(r).toMatchObject({ ok: true, pronunciation: 100 });
    const mejor = checkAnswer(speak, { type: 'speak', heard: ['banana', 'i am fine thank u'] });
    expect(mejor.ok).toBe(true);
  });

  it('falla con algo distinto e informa lo que se entendió', () => {
    expect(checkAnswer(speak, { type: 'speak', heard: ['banana split'] })).toMatchObject({
      ok: false,
      heard: 'banana split',
    });
  });

  describe('inteligibilidad (sustituciones de sonido)', () => {
    const frase = (en: string): ExerciseOf<'speak'> => ({ ...speak, en });

    it('acepta la epéntesis «espeak» en una frase corta, donde el parecido de texto fallaría', () => {
      const e = frase('Speak slowly');
      expect(checkAnswer(e, { type: 'speak', heard: ['espeak slowly'] })).toMatchObject({
        ok: true,
      });
      expect(checkAnswer(frase('Speak'), { type: 'speak', heard: ['espeak'] }).ok).toBe(true);
    });

    it('acepta /θ/ dicha como t aunque el parecido sea bajo', () => {
      const r = checkAnswer(frase('Think'), { type: 'speak', heard: ['tink'] });
      expect(r.ok).toBe(true);
      expect(r.soundHint).toBeUndefined();
    });

    it('«berry» por «very» en una frase de 3 palabras acepta y avisa del sonido', () => {
      const r = checkAnswer(frase('It is very good'), {
        type: 'speak',
        heard: ['it is berry good'],
      });
      expect(r.ok).toBe(true);
      expect(r.soundHint).toEqual({ kind: 'b-v', expected: 'very', heard: 'berry' });
    });

    it('vocal corta por larga en una frase de 3 palabras acepta y avisa', () => {
      const r = checkAnswer(frase('I like sheep'), { type: 'speak', heard: ['i like ship'] });
      expect(r).toMatchObject({
        ok: true,
        soundHint: { kind: 'long-short-i', expected: 'sheep', heard: 'ship' },
      });
    });

    it('con 2 palabras la regla no acepta, pero el parecido sí y el aviso se conserva', () => {
      const r = checkAnswer(frase('Very good'), { type: 'speak', heard: ['berry good'] });
      expect(r.soundHint?.kind).toBe('b-v');
      const corta = checkAnswer(frase('Very'), { type: 'speak', heard: ['berry'] });
      expect(corta.ok).toBe(false);
      expect(corta.soundHint).toEqual({ kind: 'b-v', expected: 'very', heard: 'berry' });
    });

    it('si falla por una palabra la nombra en vez de reprobar la frase entera sin pista', () => {
      const r = checkAnswer(frase('Thank you'), { type: 'speak', heard: ['banana you'] });
      expect(r.ok).toBe(false);
      expect(r.soundHint).toEqual({ kind: 'word', expected: 'thank', heard: 'banana' });
    });

    it('lo aceptado por regla no lleva porcentaje de pronunciación ni «heard»', () => {
      const r = checkAnswer(frase('Think'), { type: 'speak', heard: ['sink'] });
      expect(r.ok).toBe(true);
      expect(r.pronunciation).toBeUndefined();
      expect(r.heard).toBeUndefined();
    });

    it('la pista sale de la alternativa que decidió el resultado', () => {
      const r = checkAnswer(frase('It is very good'), {
        type: 'speak',
        heard: ['it is very goat', 'it is berry good'],
      });
      expect(r.ok).toBe(true);
      expect(r.soundHint).toEqual({ kind: 'b-v', expected: 'very', heard: 'berry' });
      const limpia = checkAnswer(frase('It is very good'), {
        type: 'speak',
        heard: ['it is very good', 'it is berry good'],
      });
      expect(limpia.ok).toBe(true);
    });

    it('la pista nombra la palabra que falla y no una sustitución ya aceptada', () => {
      const r = checkAnswer(frase('Think banana'), { type: 'speak', heard: ['tink zzz'] });
      expect(r.ok).toBe(false);
      expect(r.soundHint).toEqual({ kind: 'word', expected: 'banana', heard: 'zzz' });
    });

    it('una palabra mal pero con parecido alto acierta sin pista de palabra', () => {
      const r = checkAnswer(speak, { type: 'speak', heard: ['I am fine thank u'] });
      expect(r.ok).toBe(true);
      expect(r.soundHint).toBeUndefined();
    });
  });

  it('un ejercicio omitido cuenta como acierto omitido', () => {
    expect(checkAnswer(speak, { type: 'speak-skipped' })).toEqual({
      ok: true,
      skipped: true,
      correctAnswer: 'I am fine, thank you',
    });
  });

  it('escrito en lugar de dicho exige más parecido (0.9)', () => {
    expect(checkAnswer(speak, { type: 'speak-typed', text: 'I am fine thank you' }).ok).toBe(true);
    expect(checkAnswer(speak, { type: 'speak-typed', text: 'I am fine thank' }).ok).toBe(false);
    expect(checkAnswer(speak, { type: 'speak-typed', text: '' }).ok).toBe(false);
  });
});

describe('respuesta de otro tipo', () => {
  it('nunca acierta ni lanza: devuelve la respuesta correcta del ejercicio', () => {
    expect(checkAnswer(mc, { type: 'write', text: 'Hello' })).toEqual({
      ok: false,
      correctAnswer: 'Hello',
    });
    expect(checkAnswer(write, { type: 'mc', optionIndex: 0 }).ok).toBe(false);
    expect(checkAnswer(listen, { type: 'speak-skipped' }).ok).toBe(false);
    expect(checkAnswer(order, { type: 'speak', heard: ['x'] }).ok).toBe(false);
  });
});

// ---- Con el contenido semilla: toda unidad debe poder resolverse bien y mal ----

function rightAnswer(e: Exercise): Answer {
  switch (e.type) {
    case 'mc':
      return { type: 'mc', optionIndex: e.answerIndex };
    case 'order':
      return { type: 'order', words: e.en.split(' ') };
    case 'write':
      return { type: 'write', text: e.en };
    case 'match':
      return { type: 'match', mistakes: 0 };
    case 'listen':
      return { type: 'listen', text: e.en };
    case 'speak':
      return { type: 'speak', heard: [e.en] };
  }
}

function wrongAnswer(e: Exercise): Answer {
  switch (e.type) {
    case 'mc':
      return { type: 'mc', optionIndex: (e.answerIndex + 1) % e.options.length };
    case 'order':
      return { type: 'order', words: [...e.en.split(' ')].reverse() };
    case 'write':
      return { type: 'write', text: 'zzz zzz zzz' };
    case 'match':
      return { type: 'match', mistakes: 3 };
    case 'listen':
      return { type: 'listen', text: 'zzz zzz zzz' };
    case 'speak':
      return { type: 'speak', heard: ['zzz'] };
  }
}

describe('contenido semilla', () => {
  const ejercicios = seedUnits.flatMap((u) => u.exercises);

  it('hay ejercicios de los seis tipos', () => {
    expect(new Set(ejercicios.map((e) => e.type)).size).toBe(6);
  });

  it.each(ejercicios.map((e) => [e.id, e] as const))(
    '%s: acepta la respuesta correcta y rechaza una incorrecta',
    (_id, e) => {
      expect(checkAnswer(e, rightAnswer(e)).ok).toBe(true);
      expect(checkAnswer(e, wrongAnswer(e)).ok).toBe(false);
      expect(checkAnswer(e, wrongAnswer(e)).correctAnswer).toBe(correctAnswerOf(e));
    },
  );
});

describe('segundo intento al hablar (speakRetryOf)', () => {
  const frase = (en: string): ExerciseOf<'speak'> => ({ ...speak, en });
  const pide = (en: string, ...heard: string[]) =>
    speakRetryOf(frase(en), { type: 'speak', heard });

  it('un acierto limpio o con sustituciones de baja carga no lo pide', () => {
    expect(pide('I am fine, thank you', 'i am fine thank you')).toBeNull();
    expect(pide('I am fine, thank you', 'i am fine tank you')).toBeNull();
    // Basta una alternativa buena.
    expect(pide('Good morning', 'banana split', 'good morning')).toBeNull();
  });

  it('nombra el sonido aunque la frase pase: b/v y vocal larga', () => {
    expect(pide('My brother is very funny', 'my brother is berry funny')).toEqual({
      kind: 'b-v',
      expected: 'very',
      heard: 'berry',
    });
    expect(pide('I like the sheep', 'i like the ship')).toMatchObject({ kind: 'long-short-i' });
  });

  it('con las mismas palabras en número nombra la primera distinta', () => {
    expect(pide('I am fine, thank you', 'i am fine banana banana')).toEqual({
      kind: 'word',
      expected: 'thank',
      heard: 'banana',
    });
  });

  it('con otro número de palabras nombra la primera que no se oyó', () => {
    expect(pide('I work from nine to five', 'i work nine')).toEqual({
      kind: 'missing',
      expected: 'from',
    });
    // Una sustitución aceptada cuenta como oída.
    expect(pide('I speak with my mother', 'i espeak')).toEqual({
      kind: 'missing',
      expected: 'with',
    });
    // Una palabra repetida en la frase tiene que oírse las dos veces.
    expect(pide('The dog and the cat', 'the dog')).toEqual({
      kind: 'missing',
      expected: 'and',
    });
  });

  it('mira la alternativa más parecida, no la primera', () => {
    expect(pide('I work from nine to five', 'banana', 'i work from')).toEqual({
      kind: 'missing',
      expected: 'nine',
    });
  });

  it('sin nada reconocible no nombra ninguna palabra', () => {
    expect(pide('I am fine, thank you', 'banana split')).toEqual({ kind: 'unclear' });
    expect(pide('I am fine, thank you')).toEqual({ kind: 'unclear' });
    expect(pide('Hello', 'hello banana split monkey')).toEqual({ kind: 'unclear' });
    // Tampoco con el mismo número de palabras: en el repaso hay ejercicios de una sola.
    expect(pide('Hello', 'banana')).toEqual({ kind: 'unclear' });
    expect(pide('Very', 'berry')).toMatchObject({ kind: 'b-v' });
  });

  it('escribir, omitir u otro ejercicio no lo piden', () => {
    expect(speakRetryOf(speak, { type: 'speak-typed', text: 'zzz' })).toBeNull();
    expect(speakRetryOf(speak, { type: 'speak-skipped' })).toBeNull();
    expect(speakRetryOf(listen, { type: 'speak', heard: ['zzz'] })).toBeNull();
  });
});

describe('ortografía británica y americana', () => {
  const escribir = (en: string): ExerciseOf<'write'> => ({ ...write, en, alternatives: [] });
  it.each([
    ['Mom', 'Mum'],
    ['Mum', 'Mom'],
    ['My favorite color is gray', 'My favourite colour is grey'],
    ['The neighbors apologized', 'The neighbours apologised'],
  ])('«%s» acepta «%s» sin contarlo como errata', (en, text) => {
    expect(checkAnswer(escribir(en), { type: 'write', text })).toEqual({
      ok: true,
      correctAnswer: en,
    });
  });

  it('vale igual al escuchar, al hablar y al escribir en vez de hablar', () => {
    const en = 'I love my mom';
    const oido = { id: 'x', type: 'listen', en, es: '…' } as ExerciseOf<'listen'>;
    const voz = { id: 'y', type: 'speak', en, es: '…' } as ExerciseOf<'speak'>;
    const dicho = 'I love my mum';
    expect(checkAnswer(oido, { type: 'listen', text: dicho }).ok).toBe(true);
    expect(checkAnswer(voz, { type: 'speak', heard: [dicho] })).toMatchObject({
      ok: true,
      pronunciation: 100,
    });
    expect(checkAnswer(voz, { type: 'speak-typed', text: dicho }).ok).toBe(true);
  });

  it('otra palabra parecida sigue sin valer', () => {
    expect(checkAnswer(escribir('Mom'), { type: 'write', text: 'Mug' }).ok).toBe(false);
  });
});
