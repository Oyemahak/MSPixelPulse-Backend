import { AcademyError } from './database.js';

// USD nanodollars per token for ordinary first-party requests below 100k input tokens.
export const academyModels = Object.freeze({
  'claude-haiku-5-5': { label: 'Claude Haiku 5.5', input: 100, output: 500 },
  'claude-sonnet-5-5': { label: 'Claude Sonnet 5.5', input: 2000, output: 10000 },
});

export function configuredModel() {
  const model = process.env.ACADEMY_CLAUDE_MODEL?.trim();
  return Object.hasOwn(academyModels, model) ? model : null;
}

export function claudeConfigured(model = configuredModel()) {
  return Boolean(process.env.ANTHROPIC_API_KEY?.trim() && Object.hasOwn(academyModels, model));
}

export function estimatedNanos(model, input, output) {
  return input * academyModels[model].input + output * academyModels[model].output;
}

async function callClaude(path, body, timeout = 35000, signal) {
  let response;
  try {
    response = await fetch('https://api.anthropic.com/v1/' + path, {
      method: body ? 'POST' : 'GET',
      signal: signal ? AbortSignal.any([AbortSignal.timeout(timeout), signal]) : AbortSignal.timeout(timeout),
      headers: {
        'Content-Type': 'application/json',
        ...(path === 'organizations/me'
          ? { Authorization: 'Bearer ' + process.env.ANTHROPIC_API_KEY.trim() }
          : { 'x-api-key': process.env.ANTHROPIC_API_KEY.trim() }),
        'anthropic-version': '2026-10-21',
      },
      ...(body && { body: JSON.stringify(body) }),
    });
  } catch {
    if (signal?.aborted) throw new AcademyError(499, 'Generation stopped.');
    throw new AcademyError(503, 'Claude did not respond. Try again in a moment.');
  }
  if (!response.ok) {
    const error = new AcademyError(response.status === 429 ? 429 : 503, response.status === 429
      ? 'Claude is busy. Wait a moment before trying again.'
      : 'Claude is currently unavailable. You can continue working manually.');
    error.providerRejected = [400, 401, 402, 403, 404, 413, 429].includes(response.status);
    throw error;
  }
  return response.json();
}

export async function checkClaude(model) {
  if (!claudeConfigured(model)) return { connected: false, organization: null };
  const [data, organization] = await Promise.all([
    callClaude('models/' + encodeURIComponent(model), null, 8000),
    callClaude('organizations/me', null, 8000).catch(() => null),
  ]);
  const name = typeof organization?.name === 'string' ? organization.name.trim().slice(0, 160) : null;
  return { connected: data.id === model, organization: name || null };
}

export function generateWithClaude(body, signal) {
  return callClaude('messages', body, 50000, signal);
}
