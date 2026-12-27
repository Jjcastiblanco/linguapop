// Phrasal verbs frecuentes en inglés diario, escritos para este proyecto (no salen de una lista ajena).
// Sirven para avisar en el informe de un video, no para enseñar: si falta uno, se añade aquí. Quedan fuera
// los que casi siempre se entienden palabra por palabra, como «go to».
const verbo = (formas, enteros, separables) => {
  const lista = formas.split(' ');
  const pieza = (separable) => (particula) => ({
    nombre: `${lista[0]} ${particula}`,
    formas: lista,
    particula,
    separable,
  });
  return [
    ...enteros.split(' ').filter(Boolean).map(pieza(false)),
    ...separables.split(' ').filter(Boolean).map(pieza(true)),
  ];
};

export const PHRASAL_VERBS = [
  ...verbo('get gets got getting gotten', 'up on off in out along over by', 'back'),
  ...verbo('wake wakes woke waking woken', '', 'up'),
  ...verbo('give gives gave giving given', '', 'up back away'),
  ...verbo('turn turns turned turning', '', 'on off up down'),
  ...verbo('put puts putting', '', 'on away off down'),
  ...verbo('take takes took taking taken', '', 'off out away'),
  ...verbo('look looks looked looking', 'for after at', 'up'),
  ...verbo('pick picks picked picking', '', 'up'),
  ...verbo('come comes came coming', 'on in back up over', ''),
  ...verbo('go goes went going gone', 'on out back off away', ''),
  ...verbo('sit sits sat sitting', 'down up', ''),
  ...verbo('stand stands stood standing', 'up', ''),
  ...verbo('find finds found finding', '', 'out'),
  ...verbo('fill fills filled filling', '', 'in out up'),
  ...verbo('try tries tried trying', '', 'on out'),
  ...verbo('run runs ran running', 'out into away', ''),
  ...verbo('hang hangs hung hanging', 'out', 'up'),
  ...verbo('work works worked working', '', 'out'),
  ...verbo('grow grows grew growing grown', 'up', ''),
  ...verbo('slow slows slowed slowing', '', 'down'),
  ...verbo('call calls called calling', '', 'back off'),
  ...verbo('throw throws threw throwing thrown', '', 'away'),
  ...verbo('clean cleans cleaned cleaning', '', 'up'),
  ...verbo('write writes wrote writing written', '', 'down'),
  ...verbo('set sets setting', '', 'up'),
  ...verbo('break breaks broke breaking broken', 'down up', ''),
  ...verbo('make makes made making', '', 'up'),
  ...verbo('check checks checked checking', 'in', 'out'),
  ...verbo('show shows showed showing shown', 'up', ''),
  ...verbo('hurry hurries hurried hurrying', 'up', ''),
];
