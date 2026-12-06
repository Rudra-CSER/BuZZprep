import { z } from 'zod';
import type { OnboardingAnswersInput, TemplateKey } from '../schemas/onboarding';
import { getTemplate } from '../templates/catalog';
import { titleSlug } from './facts';
import type { SetupFacts } from './fields';

/**
 * Suggestions for a goal: job titles, subjects to study (with topics) and companies, written by
 * the AI from what the person said (e.g. "switch careers" + "cyber security"). They are only
 * ever offered: nothing changes until the person picks something.
 */

const text = (max: number) => z.string().trim().min(1).max(max);

export const careerSuggestionsSchema = z.object({
  /** The field in a few words, e.g. "Cyber security"; empty when the goal was unclear. */
  field: z.string().trim().max(60),
  goalTitle: z.string().trim().max(120),
  roles: z.array(text(60)).max(5),
  subjects: z.array(z.object({ title: text(60), topics: z.array(text(120)).max(12) })).max(6),
  companies: z.array(text(60)).max(10),
  stretchCompanies: z.array(text(60)).max(6),
  /** Group nicknames in the person's list (e.g. "FAANG") and the companies they stand for. */
  groups: z.array(z.object({ name: text(60), companies: z.array(text(60)).min(1).max(10) })).max(4),
});
export type CareerSuggestions = z.infer<typeof careerSuggestionsSchema>;
export type SuggestedSubject = CareerSuggestions['subjects'][number];

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const has = (list: readonly string[], item: string) => list.some((x) => same(x, item));

/** Items of `extra` not yet in `list`, appended (case-insensitive), at most `max`. */
function merge(list: readonly string[] | undefined, extra: readonly string[], max: number) {
  const out = [...(list ?? [])];
  for (const item of extra) if (!has(out, item)) out.push(item);
  return out.slice(0, max);
}

/** Add a company to a list, or take it out if it is there. */
export function toggleCompany(list: readonly string[], company: string): string[] {
  return has(list, company) ? list.filter((x) => !same(x, company)) : merge(list, [company], 20);
}

/** Replace a group nickname ("FAANG") in a list with the companies it stands for. */
export function expandCompanyGroup(
  list: readonly string[],
  group: { name: string; companies: readonly string[] },
): string[] {
  const out: string[] = [];
  for (const item of list) {
    const extra = same(item, group.name) ? group.companies : [item];
    for (const c of extra) if (!has(out, c) && (c === item || !has(list, c))) out.push(c);
  }
  return out.slice(0, 20);
}

type Track = OnboardingAnswersInput['tracks'][number];

/** Step-by-step setup: add subjects as tracks with their topics; they replace the placeholder. */
export function addSubjectTracks(
  tracks: readonly Track[],
  subjects: readonly SuggestedSubject[],
  templateKey: TemplateKey,
): Track[] {
  const generic = getTemplate(templateKey).genericTrack;
  const next = tracks.map((t) => (t.ref === generic ? { ...t, enabled: false } : t));
  const refs = new Set(next.map((t) => t.ref));
  for (const s of subjects) {
    if (next.some((t) => same(t.title, s.title))) continue;
    let ref = `custom_${titleSlug(s.title) || next.length + 1}`;
    while (refs.has(ref)) ref = `${ref}_2`;
    refs.add(ref);
    next.push({
      ref,
      title: s.title,
      kind: 'custom',
      enabled: true,
      topics: s.topics.slice(0, 30),
    });
  }
  return next.slice(0, 20);
}

/** Take a subject out again; the placeholder comes back when none of them is left. */
export function removeSubjectTrack(
  tracks: readonly Track[],
  title: string,
  templateKey: TemplateKey,
): Track[] {
  const generic = getTemplate(templateKey).genericTrack;
  const templateRefs = new Set(getTemplate(templateKey).tracks.map((t) => t.ref));
  const next = tracks.filter((t) => templateRefs.has(t.ref) || !same(t.title, title));
  const ownLeft = next.some((t) => !templateRefs.has(t.ref) && t.topics?.length);
  return ownLeft ? next : next.map((t) => (t.ref === generic ? { ...t, enabled: true } : t));
}

/** What the person picked from the suggestions in the setup chat. */
export interface SuggestionPicks {
  role?: string | null;
  goalTitle?: string | null;
  companies: readonly string[];
  stretchCompanies: readonly string[];
  subjects: readonly SuggestedSubject[];
  /** Nicknames ("FAANG") to replace with the companies they stand for. */
  groups?: readonly { name: string; companies: readonly string[] }[];
}

/** The chat's facts with the picks merged in (subjects answer the "subjects" question). */
export function applySuggestionPicks(f: SetupFacts, picks: SuggestionPicks): SetupFacts {
  const next: SetupFacts = { ...f };
  if (picks.role) next.targetRole = picks.role.slice(0, 80);
  if (picks.goalTitle) next.goalTitle = picks.goalTitle.slice(0, 120);
  for (const g of picks.groups ?? []) {
    if (next.targetCompanies) next.targetCompanies = expandCompanyGroup(next.targetCompanies, g);
    if (next.stretchCompanies) next.stretchCompanies = expandCompanyGroup(next.stretchCompanies, g);
  }
  if (picks.companies.length > 0) {
    next.targetCompanies = merge(next.targetCompanies, picks.companies, 20);
  }
  if (picks.stretchCompanies.length > 0) {
    next.stretchCompanies = merge(next.stretchCompanies, picks.stretchCompanies, 20);
  }
  if (picks.subjects.length > 0) {
    next.addTracks = merge(
      f.addTracks,
      picks.subjects.map((s) => s.title),
      6,
    );
    const generic = f.templateKey ? getTemplate(f.templateKey).genericTrack : undefined;
    if (generic) next.dropTracks = merge(f.dropTracks, [generic], 20);
    next.tracksConfirmed = true;
  }
  return next;
}
