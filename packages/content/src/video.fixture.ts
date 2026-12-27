import type { LevelPack } from './level-pack';
import type { Video } from './video';

/** Un video inventado para las pruebas: su id de YouTube no existe. */
export const videoDePrueba = (unitId: string, afterLessonId: string): Video => ({
  id: `${unitId}-v1`,
  afterLessonId,
  youtubeId: 'xxxxxxxxxxx',
  title: 'En la cafetería',
  en: { title: 'At the coffee shop' },
  start: 5,
  end: 95,
  words: [{ en: 'pick up', es: 'recoger' }],
  sounds: [
    { en: 'What are you doing?', linked: 'uárchu dúin', es: '¿Qué estás haciendo?', at: 20 },
    { en: 'I want to go.', linked: 'ai uána góu', es: 'Quiero ir.', at: 40 },
  ],
  questions: [
    {
      heard: { en: 'They are at a coffee shop.', es: 'Están en una cafetería.' },
      prompt: '¿Dónde están?',
      options: ['En una cafetería', 'En un hospital'],
      answerIndex: 0,
      en: { prompt: 'Where are they?', options: ['At a coffee shop', 'At a hospital'] },
    },
    {
      heard: { en: 'She wants a tea.', es: 'Ella quiere un té.' },
      prompt: '¿Qué quiere ella?',
      options: ['Un jugo', 'Un té'],
      answerIndex: 1,
      en: { prompt: 'What does she want?', options: ['A juice', 'A tea'] },
    },
  ],
});

/** Una copia del paquete con un video tras la segunda lección de su primera unidad. */
export function conVideo(pack: LevelPack): { pack: LevelPack; video: Video } {
  const copia = JSON.parse(JSON.stringify(pack)) as LevelPack;
  const unit = copia.units[0]!;
  const video = videoDePrueba(unit.id, unit.lessons[1]!.id);
  unit.videos = [video];
  return { pack: copia, video };
}
