import { AcademyError } from './database.js';
import { requireCourse } from './courses.js';

export function claudeConfigured() {
  return Boolean(process.env.ANTHROPIC_API_KEY?.trim() && process.env.ACADEMY_CLAUDE_MODEL?.trim());
}

async function draftWithClaude(topic) {
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    signal: AbortSignal.timeout(25000),
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY.trim(),
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: process.env.ACADEMY_CLAUDE_MODEL.trim(),
      max_tokens: 850,
      system: 'Draft one short adult beginner tutoring lesson. Write in plain Canadian English. Use plain text, short steps and one practical exercise. Return only the lesson body for staff review.',
      messages: [{ role: 'user', content: 'Lesson topic: ' + topic }],
    }),
  });
  if (!response.ok) throw new AcademyError(503, 'Claude is unavailable. Try again or write the lesson yourself.');
  const result = await response.json();
  return result.content?.filter((item) => item.type === 'text').map((item) => item.text).join('\n').trim();
}

export function registerGeneration(router, database, handle, generator = { ready: claudeConfigured, draft: draftWithClaude }) {
  router.get('/courses/:courseId/draft-tools', handle(async (req, res) => {
    await requireCourse(database(), req.academyActor, req.params.courseId, { edit: true });
    res.json({ claude: generator.ready() });
  }));
  router.post('/courses/:courseId/generate-lesson', handle(async (req, res) => {
    const db = database();
    const actor = req.academyActor;
    const course = await requireCourse(db, actor, req.params.courseId, { edit: true });
    if (course.status === 'archived') throw new AcademyError(409, 'Reopen this course to draft a lesson.');
    if (!generator.ready()) throw new AcademyError(503, 'Claude is not configured.');
    const topic = typeof req.body?.topic === 'string' ? req.body.topic.trim() : '';
    if (!topic || topic.length > 160) throw new AcademyError(400, 'Enter a lesson topic up to 160 characters.');
    const result = await db.query(
      `INSERT INTO academy.generation_budget(user_id,hour_bucket,requests) VALUES ($1,date_trunc('hour',now()),1)
       ON CONFLICT (user_id) DO UPDATE SET hour_bucket=excluded.hour_bucket,
       requests=CASE WHEN academy.generation_budget.hour_bucket=excluded.hour_bucket
       THEN academy.generation_budget.requests+1 ELSE 1 END
       WHERE academy.generation_budget.hour_bucket<>excluded.hour_bucket OR academy.generation_budget.requests<8
       RETURNING requests`, [actor.id]);
    if (!result.rows.length) throw new AcademyError(429, 'You have used your draft limit for this hour.');
    const instructions = await generator.draft(topic);
    if (!instructions) throw new AcademyError(503, 'Claude returned an empty draft. Try again.');
    res.json({ instructions });
  }));
}
