import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { accountAccessState } from '../../src/lib/accountPolicy.js';

export async function importOutline(client, owner, outline) {
  if (!accountAccessState(owner).allowed || !['admin', 'tutor'].includes(owner.role)) {
    throw new Error('The owner must be an active tutor or administrator');
  }
  const actor = String(owner._id || owner.id || '').trim();
  if (!actor || !outline.modules?.length) throw new Error('Owner and modules are required');
  await client.query('BEGIN');
  try {
    const result = await client.query(
      'INSERT INTO academy.courses (title, slug, description, estimated_minutes, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [outline.title, outline.slug, outline.description, outline.minutesPerModule * outline.modules.length, actor]
    );
    const courseId = result.rows[0].id;
    for (const [index, [title, description]] of outline.modules.entries()) {
      await client.query(
        'INSERT INTO academy.modules (course_id, position, title, description, estimated_minutes) VALUES ($1,$2,$3,$4,$5)',
        [courseId, index + 1, title, description, outline.minutesPerModule]
      );
    }
    await client.query('INSERT INTO academy.course_tutors(course_id,user_id) VALUES ($1,$2)', [courseId, actor]);
    await client.query('INSERT INTO academy.audit_events(course_id,actor_id,action) VALUES ($1,$2,$3)', [courseId, actor, 'course.import']);
    await client.query('COMMIT');
    return courseId;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, ownerId] = process.argv.slice(2);
  if (!file || !ownerId || !process.env.ACADEMY_DATABASE_URL) {
    throw new Error('Supply an outline JSON path, existing owner ID and ACADEMY_DATABASE_URL');
  }
  const { usersRepository } = await import('../../src/repositories/users.repository.js');
  const client = new pg.Client({ connectionString: process.env.ACADEMY_DATABASE_URL, connectionTimeoutMillis: 10000 });
  try {
    const owner = await usersRepository.findById(ownerId, { fresh: true });
    const outline = JSON.parse(await readFile(file, 'utf8'));
    await client.connect();
    const id = await importOutline(client, owner, outline);
    console.log('Created private draft course', id);
  } catch (error) {
    console.error('Course import failed.', error.code || error.name);
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}
