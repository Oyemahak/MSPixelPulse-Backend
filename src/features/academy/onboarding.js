import { createHash, randomBytes } from 'node:crypto';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { AcademyError, academyDatabase, transaction } from './database.js';
import { usersRepository } from '../../repositories/users.repository.js';
import { accountAccessState } from '../../lib/accountPolicy.js';
import { invalidateAuthUser } from '../../middleware/auth.js';

const tokenHash = (token) => createHash('sha256').update(token).digest('hex');

export async function createPasswordLink(db, users, actor, userId) {
  if (actor.role !== 'admin') throw new AcademyError(403, 'Administrator access required.');
  const user = await users.findById(userId, { fresh: true });
  if (!accountAccessState(user).allowed || !['tutor','student'].includes(user.role)) {
    throw new AcademyError(404, 'An active Academy account is required.');
  }
  const token = randomBytes(32).toString('hex');
  await transaction(db, async (client) => {
    await client.query(
      `INSERT INTO academy.password_setup(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '24 hours')
       ON CONFLICT(user_id) DO UPDATE SET token_hash=excluded.token_hash,expires_at=excluded.expires_at,
         consumed_at=NULL,established_at=now()`, [userId, tokenHash(token)]);
    await client.query("INSERT INTO academy.audit_events(actor_id,subject_user_id,action) VALUES($1,$2,'account.setup_link_created')", [actor.id, userId]);
  });
  return { url: 'https://mspixelpulse.com/academy/set-password#' + token, expiresInHours: 24 };
}

export function publicOnboardingRouter(database = academyDatabase, users = usersRepository) {
  const router = Router();
  const guard = rateLimit({ windowMs: 10 * 60000, limit: 10, standardHeaders: true, legacyHeaders: false });
  router.post('/set-password', guard, async (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const { token, password } = req.body ?? {};
      if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) ||
        typeof password !== 'string' || password.length < 12 || Buffer.byteLength(password) > 72) {
        throw new AcademyError(400, 'Use a valid setup link and a password of 12 to 72 bytes.');
      }
      await transaction(database(), async (client) => {
        const { rows: [setup] } = await client.query(
          'SELECT user_id FROM academy.password_setup WHERE token_hash=$1 AND consumed_at IS NULL AND expires_at>now() FOR UPDATE',
          [tokenHash(token)]);
        if (!setup) throw new AcademyError(400, 'This setup link was used or expired. Ask Academy staff for another.');
        const account = await users.findById(setup.user_id, { fresh: true });
        if (!accountAccessState(account).allowed || !['tutor','student'].includes(account.role)) {
          throw new AcademyError(400, 'This Academy account cannot be set up.');
        }
        if (!(await users.setPassword(setup.user_id, password))) throw new AcademyError(503, 'The password could not be saved.');
        invalidateAuthUser(setup.user_id);
        await client.query('UPDATE academy.password_setup SET consumed_at=now() WHERE user_id=$1', [setup.user_id]);
        await client.query("INSERT INTO academy.audit_events(actor_id,action) VALUES($1,'account.password_set')", [setup.user_id]);
      });
      res.json({ ok: true });
    } catch (error) {
      if (error instanceof AcademyError) return res.status(error.status).json({ message: error.message });
      return next(error);
    }
  });
  return router;
}
