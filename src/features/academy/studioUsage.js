import { createHash, randomUUID } from 'node:crypto';
import { AcademyError, transaction } from './database.js';
import { academyModels, claudeConfigured, configuredModel, estimatedNanos, generateWithClaude } from './claude.js';
import {
  quizDraftMessage, studioBriefMessage, studioMessage, studioVisualMessage,
  validatedQuizDraft, validatedStudioBrief, validatedStudioVisual, validateStudioResult,
} from './studioContent.js';

export function requireStaff(actor, adminOnly = false) {
  if (actor.role === 'admin' || (!adminOnly && actor.role === 'tutor')) return;
  throw new AcademyError(403, adminOnly ? 'Administrator access is required.' : 'Tutor access is required.');
}

export function studioUuid(value) {
  if (typeof value !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value)) {
    throw new AcademyError(400, 'An invalid draft identifier was supplied.');
  }
  return value;
}

export async function studioSettings(db, lock = false) {
  const { rows: [row] } = await db.query('SELECT * FROM academy.ai_settings WHERE id=true' + (lock ? ' FOR UPDATE' : ''), []);
  return { enabled: row.enabled, model: row.model || configuredModel(), dailyCents: row.daily_cents,
    monthlyCents: row.monthly_cents, hourlyLimit: row.hourly_request_limit };
}

export async function updateStudioSettings(db, actor, value) {
  requireStaff(actor, true);
  const { enabled, model, dailyCents, monthlyCents, hourlyLimit } = value ?? {};
  if (typeof enabled !== 'boolean' || !Object.hasOwn(academyModels, model) ||
    !Number.isInteger(dailyCents) || dailyCents < 1 || dailyCents > 50000 ||
    !Number.isInteger(monthlyCents) || monthlyCents < dailyCents || monthlyCents > 100000 ||
    (hourlyLimit !== undefined && (!Number.isInteger(hourlyLimit) || hourlyLimit < 1 || hourlyLimit > 60))) {
    throw new AcademyError(400, 'Choose an available model and valid daily and monthly budgets.');
  }
  return transaction(db, async (client) => {
    await client.query(`UPDATE academy.ai_settings SET enabled=$1,model=$2,daily_cents=$3,monthly_cents=$4,
       updated_by=$5,updated_at=now(),hourly_request_limit=coalesce($6,hourly_request_limit) WHERE id=true`,
      [enabled, model, dailyCents, monthlyCents, actor.id, hourlyLimit ?? null]);
    await client.query("INSERT INTO academy.audit_events(actor_id,action) VALUES($1,'ai.settings.updated')", [actor.id]);
    return studioSettings(client);
  });
}

export async function studioUsage(db, actor) {
  requireStaff(actor, true);
  const day = "date_trunc('day',now(),'UTC')";
  const month = "date_trunc('month',now(),'UTC')";
  const { rows: [totals] } = await db.query(
    `SELECT count(*) FILTER (WHERE created_at >= ${day})::int AS "requestsToday",
       count(*)::int AS "requestsMonth",
       coalesce(sum(input_tokens),0)::float8 AS "inputTokens",
       coalesce(sum(output_tokens),0)::float8 AS "outputTokens",
       coalesce(sum(billed_nanos) FILTER (WHERE created_at >= ${day}),0)::float8 AS "dailyNanos",
       coalesce(sum(billed_nanos),0)::float8 AS "monthlyNanos"
     FROM academy.ai_generations WHERE created_at >= ${month}`);
  const { rows: byStaff } = await db.query(
    `SELECT actor_id AS "userId",count(*)::int AS requests,
       sum(input_tokens)::float8 AS "inputTokens",sum(output_tokens)::float8 AS "outputTokens",
       sum(billed_nanos)::float8 AS nanos
     FROM academy.ai_generations WHERE created_at >= ${month}
     GROUP BY actor_id ORDER BY nanos DESC LIMIT 100`);
  return { ...totals, byStaff };
}

function generationMessage(input, model, kind) {
  if (kind === 'quiz') return quizDraftMessage(input, model);
  if (kind === 'brief') return studioBriefMessage(input, model);
  if (kind === 'visual') return studioVisualMessage(input, model);
  return studioMessage(input, model, kind === 'lesson-text');
}

async function reserve(db, actor, input, courseId, kind, key, reuse, provider, custom) {
  return transaction(db, async (client) => {
    const settings = await studioSettings(client, true);
    const model = settings.model || (provider !== defaultProvider ? 'claude-haiku-5-5' : null);
    if (!settings.enabled || !provider.ready(model)) throw new AcademyError(503, 'Claude drafting is disabled or unavailable.');
    const message = custom ? custom.message(input, model) : generationMessage(input, model, kind);
    const hash = createHash('sha256').update(JSON.stringify({ version: 1, message, courseId })).digest('hex');
    const { rows: [duplicate] } = await client.query(
      'SELECT id,status,result,source_hash FROM academy.ai_generations WHERE actor_id=$1 AND request_key=$2',
      [actor.id, key]);
    if (duplicate) {
      if (duplicate.source_hash === hash && duplicate.status === 'succeeded') return { id: duplicate.id, result: duplicate.result, cached: true };
      throw new AcademyError(409, 'This request already ran. Generate again to start a new request.');
    }
    const { rows: [previous] } = await client.query(
      `SELECT id,result,status FROM academy.ai_generations WHERE actor_id=$1 AND source_hash=$2
       AND (status='reserved' OR ($3 AND status='succeeded' AND result->>'discardedAt' IS NULL))
       AND created_at >= now()-interval '24 hours'
       ORDER BY (status='reserved') DESC,created_at DESC LIMIT 1`, [actor.id, hash, reuse]);
    if (previous?.status === 'reserved') throw new AcademyError(409, 'That draft is already being generated.');
    if (previous) return { id: previous.id, result: previous.result, cached: true };

    const inputCeiling = Buffer.byteLength(JSON.stringify(message), 'utf8') + 4096;
    const estimate = estimatedNanos(model, inputCeiling, message.max_tokens);
    const { rows: [usage] } = await client.query(
      `SELECT count(*) FILTER (WHERE actor_id=$1 AND created_at >= now()-interval '1 hour')::int AS hourly,
         coalesce(sum(billed_nanos) FILTER (WHERE created_at >= date_trunc('day',now(),'UTC')),0)::float8 AS daily,
         coalesce(sum(billed_nanos) FILTER (WHERE created_at >= date_trunc('month',now(),'UTC')),0)::float8 AS monthly
       FROM academy.ai_generations WHERE created_at >= least(date_trunc('month',now(),'UTC'),now()-interval '1 hour')`, [actor.id]);
    const monthCost = usage.monthly;
    if (usage.hourly >= settings.hourlyLimit) throw new AcademyError(429, 'You have reached your hourly draft limit.');
    if (usage.daily + estimate > settings.dailyCents * 10000000 || monthCost + estimate > settings.monthlyCents * 10000000) {
      throw new AcademyError(429, 'This request would exceed the Academy AI budget.');
    }
    const { rows: [job] } = await client.query(
      `INSERT INTO academy.ai_generations(actor_id,course_id,source_hash,request_key,model,kind,status,billed_nanos)
       VALUES ($1,$2,$3,$4,$5,$6,'reserved',$7) RETURNING id`, [actor.id, courseId, hash, key, model, kind, estimate]);
    return { id: job.id, model, message };
  });
}

const defaultProvider = { ready: claudeConfigured, generate: generateWithClaude };

export async function generateStudioDraft(db, actor, input, options = {}, provider = defaultProvider) {
  requireStaff(actor);
  const { courseId = null, kind = 'studio', requestKey = randomUUID(), reuse = true, custom = null, signal } = options;
  const job = await reserve(db, actor, input, courseId, kind, studioUuid(requestKey), reuse, provider, custom);
  if (job.cached) return job;
  let packet;
  try {
    packet = await provider.generate(job.message, signal);
  } catch (error) {
    const status = error.providerRejected ? 'rejected' : 'uncertain';
    await db.query(`UPDATE academy.ai_generations SET status=$2,
      billed_nanos=CASE WHEN $2='rejected' THEN 0 ELSE billed_nanos END WHERE id=$1`, [job.id, status]);
    throw error;
  }
  const inputTokens = Number(packet.usage?.input_tokens);
  const outputTokens = Number(packet.usage?.output_tokens);
  const hasUsage = Number.isSafeInteger(inputTokens) && inputTokens >= 0 && Number.isSafeInteger(outputTokens) && outputTokens >= 0;
  let result;
  try {
    const raw = packet.content?.filter((item) => item.type === 'text').map((item) => item.text).join('\n').trim();
    if (!raw || packet.stop_reason === 'max_tokens' || !hasUsage) throw new Error('Incomplete draft');
    if (custom) result = custom.parse(JSON.parse(raw));
    else if (kind === 'lesson-text') result = { instructions: raw.slice(0, 20000) };
    else if (kind === 'quiz') result = validatedQuizDraft(JSON.parse(raw));
    else if (kind === 'brief') result = validatedStudioBrief(JSON.parse(raw));
    else if (kind === 'visual') result = validatedStudioVisual(JSON.parse(raw));
    else result = validateStudioResult(JSON.parse(raw), input.moduleCount);
    if (!custom && kind === 'studio' && result.modules.length !== input.moduleCount) throw new Error('Incomplete module list');
  } catch {
    // A response can consume API credits even when the draft is invalid.
    await db.query(`UPDATE academy.ai_generations SET status='uncertain',
      billed_nanos=coalesce($2,billed_nanos),input_tokens=$3,output_tokens=$4 WHERE id=$1`,
    [job.id, hasUsage ? estimatedNanos(job.model, inputTokens, outputTokens) : null, hasUsage ? inputTokens : 0, hasUsage ? outputTokens : 0]);
    const message = {
      quiz: 'The quiz draft was incomplete. Try a narrower topic.',
      brief: 'Studio could not read the clarification. Add a little more detail and try again.',
      visual: 'The visual draft was incomplete. Try a more specific diagram or walkthrough.',
    }[kind];
    throw new AcademyError(422, custom?.problem || message || 'The draft was incomplete. Try fewer modules or fewer materials at once.');
  }
  await db.query(`UPDATE academy.ai_generations SET status='succeeded',billed_nanos=$2,
    input_tokens=$3,output_tokens=$4,result=$5 WHERE id=$1`,
  [job.id, estimatedNanos(job.model, inputTokens, outputTokens), inputTokens, outputTokens, JSON.stringify(result)]);
  return { id: job.id, result, cached: false };
}
