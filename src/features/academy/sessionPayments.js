import { AcademyError, transaction } from './database.js';
import { audit, boundedText, identifier, integer, option, requireAdmin, validPaymentDate, uuid } from './operationsData.js';

function emptyTotals() {
  return { billed_cents: 0, paid_cents: 0, outstanding_cents: 0 };
}

export async function sessionPayments(db, actor) {
  if (!['admin','student'].includes(actor.role)) throw new AcademyError(403, 'Billing access is restricted.');
  const admin = actor.role === 'admin';
  const { rows } = await db.query(`SELECT bill.*, COALESCE(records.paid, 0)::int AS paid_cents,
      COALESCE(records.payments,'[]'::jsonb) AS payments
    FROM academy.hourly_session_bills bill
    LEFT JOIN LATERAL (
      SELECT SUM(p.amount_cents) AS paid,
        jsonb_agg(jsonb_build_object('id',p.id,'amount_cents',p.amount_cents,'paid_at',p.paid_at,'method',p.method)
          ORDER BY p.paid_at DESC,p.created_at DESC,p.id) AS payments
      FROM academy.payments p
      WHERE p.session_id=bill.session_id AND p.student_id=bill.student_id AND p.voided_at IS NULL
    ) records ON TRUE
    WHERE ${admin ? 'TRUE' : 'bill.student_id=$1'}
    ORDER BY bill.starts_at DESC,bill.session_id,bill.student_id`, admin ? [] : [actor.id]);

  const totals = emptyTotals();
  const sessions = rows.map((row) => {
    const outstanding = Math.max(0, row.billed_cents - row.paid_cents);
    const status = outstanding === 0 ? 'paid' : row.paid_cents > 0 ? 'partial' : 'unpaid';
    totals.billed_cents += row.billed_cents;
    totals.paid_cents += row.paid_cents;
    totals.outstanding_cents += outstanding;
    return { ...row, status, outstanding_cents: outstanding };
  });
  return { sessions, totals };
}

export async function updateSessionPayment(db, actor, sessionId, studentId, input) {
  requireAdmin(actor);
  uuid(sessionId, 'Class');
  identifier(studentId, 'student');
  const id = uuid(input?.id, 'Payment reference');
  const status = option(input?.status, ['unpaid','partial','paid'], 'payment status');
  const amount = status === 'partial' ? integer(input?.amountCents, 1, 12000000, 'Amount in cents') : null;
  const date = status === 'unpaid' ? null : validPaymentDate(input?.paidAt);
  const reason = status === 'unpaid' ? boundedText(input?.reason, 500, 'a reason for voiding the payments') : '';
  const request = JSON.stringify({ status, amount, date, reason });
  return transaction(db, async (client) => {
    // Lock in the same order as attendance edits so payments see a confirmed billable duration.
    await client.query('SELECT id FROM academy.sessions WHERE id=$1 FOR UPDATE', [sessionId]);
    const { rows: [bill] } = await client.query(
      'SELECT * FROM academy.hourly_session_bills WHERE session_id=$1 AND student_id=$2', [sessionId, studentId]);
    if (!bill) throw new AcademyError(404, 'Completed hourly class not found.');

    const accepted = await client.query(`INSERT INTO academy.session_payment_updates(id,session_id,student_id,actor_id,request)
      VALUES($1,$2,$3,$4,$5::jsonb) ON CONFLICT (id) DO NOTHING RETURNING id`,
    [id, sessionId, studentId, actor.id, request]);
    if (!accepted.rows.length) {
      const existing = await client.query(`SELECT id FROM academy.session_payment_updates
        WHERE id=$1 AND session_id=$2 AND student_id=$3 AND actor_id=$4 AND request=$5::jsonb`,
      [id, sessionId, studentId, actor.id, request]);
      if (!existing.rows.length) throw new AcademyError(409, 'This payment reference is already in use.');
      return { id };
    }

    const { rows: [existing] } = await client.query(`SELECT coalesce(sum(amount_cents),0)::int AS paid
      FROM academy.payments WHERE session_id=$1 AND student_id=$2 AND voided_at IS NULL`, [sessionId, studentId]);
    if (status === 'unpaid') {
      if (!existing.paid) return { id };
      if (!reason) throw new AcademyError(400, 'Enter a reason to reverse the recorded payments for this class.');
      await client.query(`UPDATE academy.payments SET voided_at=now(),voided_by=$3,void_reason=$4
        WHERE session_id=$1 AND student_id=$2 AND voided_at IS NULL`, [sessionId, studentId, actor.id, reason]);
      await audit(client, actor, 'payment.session_voided', bill.course_id, studentId);
      return { id };
    }
    const remaining = bill.billed_cents - existing.paid;
    if (remaining <= 0) throw new AcademyError(409, 'This class already has no outstanding balance.');
    const received = status === 'paid' ? remaining : amount;
    if (status === 'partial' && received >= remaining) {
      throw new AcademyError(400, 'Enter less than the outstanding balance or mark the class as Paid.');
    }
    const payment = await client.query(`INSERT INTO academy.payments (id,course_id,student_id,session_id,amount_cents,paid_at,method,recorded_by)
      VALUES($1,$2,$3,$4,$5,$6,'e_transfer',$7) ON CONFLICT (id) DO NOTHING RETURNING id`,
    [id, bill.course_id, studentId, sessionId, received, date, actor.id]);
    if (!payment.rows.length) throw new AcademyError(409, 'This payment reference is already in use.');
    await audit(client, actor, 'payment.session_recorded', bill.course_id, studentId);
    return { id };
  });
}
