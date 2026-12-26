export type { Answer, AnswerResult, ExerciseOf } from './answer';
export {
  MATCH_MAX_MISTAKES,
  SPEAK_PASS_SIMILARITY,
  SPEAK_TYPED_PASS_SIMILARITY,
  TYPO_MAX_DISTANCE,
  TYPO_MIN_LENGTH,
  TYPO_MIN_WORD_LENGTH,
  checkAnswer,
  correctAnswerOf,
  isCorrectPair,
  speakRetryOf,
  type SpeakRetry,
} from './check';
export {
  ACCEPTED_SUBSTITUTIONS,
  WARNED_MIN_WORDS,
  WARNED_SUBSTITUTIONS,
  judgeSpeech,
  substitutionOf,
  type SoundHint,
  type SoundSubstitution,
  type SpeechJudgement,
} from './sounds';
