import { dayStudyPlanSchema, studyPlanTextSchema } from '@buzzprep/shared';
import { Router } from 'express';
import type { AppContext } from '../../context';
import { parseDate } from '../../lib/params';
import { auth, requireAuth } from '../../middleware/auth';
import { loadAgenda } from './agenda.service';
import { getDayStudyPlan, parseStudyPlan, setDayStudyPlan } from './study-plan.service';

/** /api/v1/study-plan — a day's study time, end time and Pomodoro style. */
export function studyPlanRouter(ctx: AppContext): Router {
  const r = Router();
  r.use(requireAuth);

  r.post('/parse', async (req, res) => {
    const { text } = studyPlanTextSchema.parse(req.body);
    res.json({ plan: await parseStudyPlan(auth(req).userId, text, ctx.ai) });
  });

  r.get('/:date', async (req, res) => {
    res.json(await getDayStudyPlan(auth(req).userId, parseDate(req.params.date), loadAgenda));
  });

  r.put('/:date', async (req, res) => {
    const { userId } = auth(req);
    const plan = await setDayStudyPlan(
      userId,
      parseDate(req.params.date),
      dayStudyPlanSchema.parse(req.body),
      loadAgenda,
    );
    ctx.notifications.queueReconcile(userId);
    res.json(plan);
  });

  return r;
}
