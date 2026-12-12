// Signs a staff member in to the Academy API for the local media scripts. Nothing secret is printed or saved.
// Set ACADEMY_STAFF_EMAIL and ACADEMY_STAFF_PASSWORD, or type them when asked. ACADEMY_API chooses the server.
import { createInterface } from 'node:readline';

export const api = (process.env.ACADEMY_API || 'https://api.mspixelpulse.com/api').replace(/\/$/, '');

function ask(question, hidden = false) {
  const reader = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden) reader._writeToOutput = (text) => { if (text.includes(question)) process.stdout.write(question); };
  return new Promise((resolve) => reader.question(question, (answer) => { reader.close(); if (hidden) process.stdout.write('\n'); resolve(answer.trim()); }));
}

export async function signIn() {
  const email = process.env.ACADEMY_STAFF_EMAIL || await ask('Staff email: ');
  const password = process.env.ACADEMY_STAFF_PASSWORD || await ask('Password: ', true);
  const response = await fetch(api + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
  const session = await response.json().catch(() => ({}));
  if (!session.token) throw new Error('Sign-in did not succeed (' + response.status + ').');
  return session.token;
}

export async function send(token, path, method = 'GET', body) {
  return fetch(api + '/academy' + path, {
    method, headers: { authorization: 'Bearer ' + token, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
}

export async function request(token, path, method = 'GET', body) {
  const response = await send(token, path, method, body);
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(method + ' ' + path.replace(/[0-9a-f-]{36}/g, '…') + ' answered ' + response.status + (data?.message ? ': ' + data.message : ''));
  return data;
}
