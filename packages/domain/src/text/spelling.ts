/**
 * Formas británicas y la americana que les corresponde. Solo cambia cómo se escribe la misma palabra:
 * no están las que son otra palabra («flat» y «apartment») ni las que en americano significan otra
 * cosa («storey» y «story», «tyre» y «tire», «draught» y «draft»).
 */
const OUR = ['col', 'fav', 'flav', 'hon', 'hum', 'lab', 'neighb', 'rum', 'behavi', 'harb', 'vap'];
const OUR_ENDINGS = ['', 's', 'ed', 'ing', 'ful', 'able', 'ite', 'ites', 'hood', 'hoods', 'less'];
const ISE = [
  'apolog',
  'critic',
  'emphas',
  'memor',
  'organ',
  'real',
  'recogn',
  'special',
  'summar',
  'visual',
];
const ISE_ENDINGS = ['e', 'es', 'ed', 'ing', 'er', 'ers', 'ation', 'ations'];

const BRITISH: ReadonlyMap<string, string> = new Map([
  ...OUR.flatMap((s) => OUR_ENDINGS.map((e) => [`${s}our${e}`, `${s}or${e}`] as const)),
  ...ISE.flatMap((s) => ISE_ENDINGS.map((e) => [`${s}is${e}`, `${s}iz${e}`] as const)),
  ...Object.entries({
    mum: 'mom',
    mums: 'moms',
    mummy: 'mommy',
    grey: 'gray',
    centre: 'center',
    centres: 'centers',
    theatre: 'theater',
    theatres: 'theaters',
    metre: 'meter',
    metres: 'meters',
    kilometre: 'kilometer',
    kilometres: 'kilometers',
    litre: 'liter',
    litres: 'liters',
    travelled: 'traveled',
    travelling: 'traveling',
    traveller: 'traveler',
    travellers: 'travelers',
    cancelled: 'canceled',
    cancelling: 'canceling',
    jewellery: 'jewelry',
    programme: 'program',
    programmes: 'programs',
    practise: 'practice',
    practised: 'practiced',
    practising: 'practicing',
    licence: 'license',
    defence: 'defense',
    catalogue: 'catalog',
    dialogue: 'dialog',
    aeroplane: 'airplane',
    aeroplanes: 'airplanes',
    pyjamas: 'pajamas',
    cosy: 'cozy',
    analyse: 'analyze',
    analysed: 'analyzed',
  }),
]);

/** Pone en su forma americana cada palabra de un texto ya en minúsculas, para comparar las dos por igual. */
export const sameSpelling = (text: string): string =>
  text
    .split(' ')
    .map((word) => BRITISH.get(word) ?? word)
    .join(' ');
