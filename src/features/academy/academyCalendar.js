import { google } from 'googleapis';
import { AcademyError, transaction } from './database.js';
import { audit, uuid } from './operationsData.js';

const names = [
  'ACADEMY_CALENDAR_ID', 'ACADEMY_CALENDAR_CLIENT_ID',
  'ACADEMY_CALENDAR_CLIENT_SECRET', 'ACADEMY_CALENDAR_REFRESH_TOKEN',
];

export function calendarConfigured() {
  return names.every((name) => process.env[name]?.trim()) &&
    /@group\.calendar\.google\.com$/i.test(process.env.ACADEMY_CALENDAR_ID.trim());
}

function provider() {
  if (!calendarConfigured()) throw new AcademyError(503, 'The dedicated Academy calendar needs authorization.');
  const [calendarId,clientId,secret,refreshToken] = names.map((name) => process.env[name].trim());
  const auth = new google.auth.OAuth2(clientId,secret);
  auth.setCredentials({ refresh_token:refreshToken });
  const api = google.calendar({version:'v3',auth,timeout:8500});
  return { api,calendarId };
}

function staffOnly(actor) {
  if (!['admin','tutor'].includes(actor.role)) throw new AcademyError(403, 'Teaching access required.');
}

export async function calendarStatus(_db,actor) {
  staffOnly(actor);
  return { configured:calendarConfigured() };
}

export async function syncCalendarSession(db,actor,id,calendar = provider) {
  staffOnly(actor);
  const sessionId = uuid(id,'Class');
  return transaction(db, async (client) => {
    const { rows: [session] } = await client.query(`SELECT s.*,c.title FROM academy.sessions s
      JOIN academy.courses c ON c.id=s.course_id WHERE s.id=$1 FOR UPDATE OF s`,[sessionId]);
    if (!session || (actor.role === 'tutor' && session.tutor_id !== actor.id)) throw new AcademyError(404,'Class not found.');
    const { api,calendarId } = calendar();
    const eventId = session.calendar_event_id || 'mspa'+sessionId.replaceAll('-','');
    const params = { calendarId,eventId,sendUpdates:'none' };
    try {
      if (session.state === 'cancelled') {
        if (session.calendar_event_id) {
          try { await api.events.delete(params); }
          catch (error) { if (![404,410].includes(Number(error.code))) throw error; }
        }
      } else {
        const start = new Date(session.starts_at);
        const end = new Date(+start + session.scheduled_minutes * 60000);
        const event = {
          summary: 'Academy · ' + session.title, visibility:'private',
          start:{dateTime:start.toISOString(),timeZone:'America/Toronto'},
          end:{dateTime:end.toISOString(),timeZone:'America/Toronto'},
          extendedProperties:{private:{academySession:sessionId}},
        };
        try {
          await api.events.patch({ ...params, requestBody:event });
        } catch (error) {
          if (Number(error.code) !== 404) throw error;
          try { await api.events.insert({ calendarId,sendUpdates:'none',requestBody:{ id:eventId,...event } }); }
          catch (failure) {
            if (Number(failure.code) !== 409) throw failure;
            await api.events.patch({ ...params,requestBody:event });
          }
        }
      }
    } catch {
      throw new AcademyError(502,'Google Calendar did not accept the change. Check the authorized calendar connection.');
    }
    await client.query('UPDATE academy.sessions SET calendar_event_id=$2,calendar_synced_at=now() WHERE id=$1',
      [sessionId,session.state === 'cancelled' ? null : eventId]);
    await audit(client,actor,'session.calendar_synced',session.course_id);
    return { synced:true };
  });
}
