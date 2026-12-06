import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../context';
import { auth, requireAuth } from '../../middleware/auth';
import {
  completeOnboarding,
  getSavedAnswers,
  getTemplateDefaults,
  listTemplates,
  previewOnboarding,
} from './onboarding.service';
import {
  savedSetup,
  setupAssistantInfo,
  setupChatRequestSchema,
  setupChatTurn,
  setupSuggestRequestSchema,
  suggestForGoal,
} from './setup-chat.service';

/** /api/v1/onboarding — the setup chat and the step-by-step wizard. */
export function onboardingRouter(ctx: AppContext): Router {
  const r = Router();
  r.use(requireAuth);

  r.get('/templates', (_req, res) => {
    res.json({ templates: listTemplates() });
  });

  r.get('/templates/:key/defaults', async (req, res) => {
    const answers = await getTemplateDefaults(auth(req).userId, String(req.params.key), {
      timezone: req.query.timezone,
      today: req.query.today,
    });
    res.json({ answers });
  });

  r.get('/answers', async (req, res) => {
    res.json({ answers: await getSavedAnswers(auth(req).userId) });
  });

  r.post('/complete', async (req, res) => {
    const { userId } = auth(req);
    const { answers } = z.object({ answers: z.unknown() }).parse(req.body);
    const { summary, week } = await completeOnboarding(userId, answers);
    ctx.notifications.queueReconcile(userId, 100);
    res.json({ ok: true, summary, week });
  });

  r.post('/preview', (req, res) => {
    res.json(previewOnboarding(req.body?.answers));
  });

  /**
   * Whether the setup chat is available (and which provider reads the answers), plus the facts
   * behind the user's saved setup so a re-run starts from them.
   */
  r.get('/assistant', async (req, res) => {
    const info = setupAssistantInfo(ctx.ai);
    const saved = info.available
      ? await savedSetup(auth(req).userId)
      : { savedFacts: null, savedSubjectTopics: {} };
    res.json({ ...info, ...saved });
  });

  /** One turn of the setup chat. The browser keeps the conversation; nothing is stored. */
  r.post('/chat', async (req, res) => {
    const input = setupChatRequestSchema.parse(req.body);
    res.json(await setupChatTurn(auth(req).userId, input, ctx.ai));
  });

  /** Roles, subjects and companies to suggest for a goal (offered, never applied by itself). */
  r.post('/suggest', async (req, res) => {
    const input = setupSuggestRequestSchema.parse(req.body);
    res.json(await suggestForGoal(auth(req).userId, input, ctx.ai));
  });

  return r;
}
