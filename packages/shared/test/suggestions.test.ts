import { describe, expect, it } from 'vitest';
import { onboardingAnswersSchema } from '../src/schemas/onboarding';
import {
  addSubjectTracks,
  answersFromSetupFacts,
  applySuggestionPicks,
  careerSuggestionsSchema,
  expandCompanyGroup,
  missingSetupTopics,
  removeSubjectTrack,
  setupFactsFromAnswers,
  subjectTopicsFromAnswers,
  toggleCompany,
  type SetupFacts,
  type SuggestedSubject,
} from '../src/setup';
import { defaultAnswers, generatePlan } from '../src/templates/generate';

const ctx = { today: '2026-12-06', timezone: 'Asia/Kolkata' };

const subjects: SuggestedSubject[] = [
  {
    title: 'Networking fundamentals',
    topics: ['OSI and TCP/IP', 'DNS, HTTP and TLS', 'Subnetting'],
  },
  { title: 'Linux and scripting', topics: ['Permissions', 'Bash scripting', 'Log analysis'] },
  { title: 'Web application security', topics: ['OWASP Top 10', 'Burp Suite basics'] },
];

const careerSwitch: SetupFacts = {
  templateKey: 'career_transition',
  targetRole: 'Cyber security',
  deadline: '2027-09-01',
  hasFixedWork: false,
  currentBedtime: '23:30',
  currentWake: '07:30',
  weekdayStudyMinutes: 180,
  weekendStudyMinutes: 240,
  restDays: [7],
  exercise: false,
};

describe('career suggestions', () => {
  it('needs the field before a career switch can be planned', () => {
    expect(missingSetupTopics({ templateKey: 'career_transition' })[0]).toEqual({
      topic: 'goal',
      fields: ['targetRole'],
    });
  });

  it('validates what the model suggests', () => {
    const ok = careerSuggestionsSchema.safeParse({
      field: 'Cyber security',
      goalTitle: 'Land a SOC analyst role',
      roles: ['SOC Analyst'],
      subjects,
      companies: ['CrowdStrike'],
      stretchCompanies: ['Google'],
      groups: [{ name: 'MANGS', companies: ['Meta', 'Apple'] }],
    });
    expect(ok.success).toBe(true);
    expect(careerSuggestionsSchema.safeParse({ field: 'x', roles: 'nope' }).success).toBe(false);
  });

  it('toggles companies and expands group nicknames', () => {
    expect(toggleCompany(['Google'], 'crowdstrike')).toEqual(['Google', 'crowdstrike']);
    expect(toggleCompany(['Google', 'CrowdStrike'], 'crowdstrike')).toEqual(['Google']);
    expect(
      expandCompanyGroup(['Zscaler', 'MANGS'], {
        name: 'MANGS',
        companies: ['Meta', 'Apple', 'Zscaler', 'Google'],
      }),
    ).toEqual(['Zscaler', 'Meta', 'Apple', 'Google']);
  });

  it('puts picked subjects (with their topics) in place of the placeholder subject', () => {
    const facts = applySuggestionPicks(careerSwitch, {
      role: 'SOC Analyst',
      companies: ['CrowdStrike', 'Zscaler'],
      stretchCompanies: ['Google'],
      subjects,
    });
    expect(facts).toMatchObject({
      targetRole: 'SOC Analyst',
      targetCompanies: ['CrowdStrike', 'Zscaler'],
      stretchCompanies: ['Google'],
      addTracks: subjects.map((s) => s.title),
      dropTracks: ['core_skills'],
      tracksConfirmed: true,
    });
    expect(missingSetupTopics(facts)).toEqual([]);

    const topics = Object.fromEntries(subjects.map((s) => [s.title, s.topics]));
    const answers = onboardingAnswersSchema.parse(answersFromSetupFacts(facts, ctx, topics));
    const { bundle } = generatePlan(answers);
    // The first suggested subject gets the main daily session, with real topics.
    const main = bundle.schedule!.activities.find((a) => a.ref === 'session_main')!;
    expect(main.title).toBe('Networking fundamentals deep work');
    expect(bundle.tracks.map((t) => t.title)).toEqual([
      'Portfolio projects',
      'Job search',
      'Networking fundamentals',
      'Linux and scripting',
      'Web application security',
    ]);
    expect(
      bundle.tracks.find((t) => t.title === 'Linux and scripting')!.topics.map((t) => t.title),
    ).toEqual(['Permissions', 'Bash scripting', 'Log analysis']);
    expect(bundle.career!.applications.map((a) => [a.company, a.tier])).toEqual([
      ['Google', 'dream'],
      ['CrowdStrike', 'target'],
      ['Zscaler', 'target'],
    ]);
    // A re-run keeps the topics and the companies.
    expect(subjectTopicsFromAnswers(answers)).toEqual(topics);
    expect(setupFactsFromAnswers(answers)).toMatchObject({
      stretchCompanies: ['Google'],
      dropTracks: ['core_skills'],
    });
  });

  it('replaces a group nickname the person picked', () => {
    const facts = applySuggestionPicks(
      { ...careerSwitch, targetCompanies: ['MANGS', 'Zscaler'] },
      {
        companies: ['CrowdStrike'],
        stretchCompanies: [],
        subjects: [],
        groups: [{ name: 'MANGS', companies: ['Meta', 'Apple', 'Netflix', 'Google'] }],
      },
    );
    expect(facts.targetCompanies).toEqual([
      'Meta',
      'Apple',
      'Netflix',
      'Google',
      'Zscaler',
      'CrowdStrike',
    ]);
  });

  it('adds and removes subjects in the step-by-step setup', () => {
    const base = defaultAnswers('career_transition', ctx);
    const added = addSubjectTracks(base.tracks, subjects.slice(0, 2), 'career_transition');
    expect(added.find((t) => t.ref === 'core_skills')!.enabled).toBe(false);
    expect(added.filter((t) => t.ref.startsWith('custom_')).map((t) => t.topics?.length)).toEqual([
      3, 3,
    ]);
    // Adding the same subject twice changes nothing.
    expect(addSubjectTracks(added, subjects.slice(0, 1), 'career_transition')).toEqual(added);
    const one = removeSubjectTrack(added, 'Networking fundamentals', 'career_transition');
    expect(one.find((t) => t.ref === 'core_skills')!.enabled).toBe(false);
    const none = removeSubjectTrack(one, 'Linux and scripting', 'career_transition');
    expect(none.find((t) => t.ref === 'core_skills')!.enabled).toBe(true);
    expect(none.some((t) => t.ref.startsWith('custom_'))).toBe(false);
  });
});
