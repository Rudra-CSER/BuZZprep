/**
 * The setup chat's data model: facts collected from free-form answers, validated field by field
 * and turned into onboarding answers deterministically. The AI only extracts and asks.
 */
export {
  parseBool,
  parseClock,
  parseDate,
  parseDays,
  parseMinutes,
  parseSetupValue,
  parseTemplate,
  sanitizeSetupFacts,
  SETUP_FIELD_KEYS,
  SETUP_FIELDS,
  SETUP_TOPICS,
  setupFactsSchema,
  type ParsedValue,
  type SetupFacts,
  type SetupField,
  type SetupTopic,
} from './fields';
export {
  answersFromSetupFacts,
  applySetupUpdates,
  missingSetupTopics,
  setupConflicts,
  setupFactsFromAnswers,
  subjectTopicsFromAnswers,
  summarizeSetupFacts,
  titleSlug,
  type AppliedSetupUpdates,
  type MissingTopic,
  type SetupSummaryLine,
  type SetupUpdate,
} from './facts';
export {
  addSubjectTracks,
  applySuggestionPicks,
  careerSuggestionsSchema,
  expandCompanyGroup,
  removeSubjectTrack,
  toggleCompany,
  type CareerSuggestions,
  type SuggestedSubject,
  type SuggestionPicks,
} from './suggestions';
export {
  answerFromMessage,
  clarifyQuestion,
  isSkipReply,
  setupQuestion,
  stuckQuestion,
  typicalAnswer,
  type SetupQuestion,
  type TypicalAnswer,
} from './questions';
