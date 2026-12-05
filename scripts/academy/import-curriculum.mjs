import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';
import { usersRepository } from '../../src/repositories/users.repository.js';
import { googleDrive } from '../../src/google/drive.js';
import { academyDriveStorage } from '../../src/features/academy/materials.js';
import { academyRichField } from '../../src/features/academy/richText.js';

const root = process.argv[2];
const dbPath = process.argv[3];
const mode = process.argv[4];
if (!root || !dbPath || !['--dry-run', '--apply'].includes(mode)) {
  throw new Error('Pass materials folder, database connection file and --dry-run or --apply.');
}
const source = JSON.parse(await readFile(join(root, '..', '.build', 'curriculum.json'), 'utf8'));
const content = await Promise.all(source.modules.map(async (unit) => ({
  ...unit,
  lesson: { title: unit.lesson.title, ...academyRichField({ instructionsHtml: unit.lesson.html }, 'instructions', 20000) },
  assignment: { ...unit.assignment, ...academyRichField({ instructionsHtml: unit.assignment.html }, 'instructions', 12000) },
  materials: await Promise.all(unit.materials.map(async (file) => {
    if (!/^[a-z0-9.-]+\.(pptx|pdf)$/.test(file.filename)) throw new Error('Invalid resource filename.');
    const bytes = await readFile(join(root, file.filename));
    const expected = file.filename.endsWith('.pdf') ? '%PDF-' : 'PK';
    if (bytes.subarray(0, expected.length).toString() !== expected) throw new Error('Invalid resource file.');
    return { ...file, bytes, checksum: createHash('md5').update(bytes).digest('hex') };
  })),
})));
if (content.length !== 10 || content.reduce((sum, unit) => sum + unit.estimatedMinutes, 0) !== 1200) {
  throw new Error('The curriculum must contain ten modules totalling twenty hours.');
}
if (mode === '--dry-run') {
  console.log('Validated', content.length, 'lessons and assignments with', content.flatMap((unit) => unit.materials).length, 'materials.');
  process.exit(0);
}
const owner = await usersRepository.findByEmail(process.env.SUPER_ADMIN_EMAIL);
if (owner?.role !== 'admin' || owner.accountStatus !== 'active') throw new Error('An active owner account is required.');
const actor = owner._id || owner.id;
const client = new pg.Client({ connectionString: (await readFile(dbPath, 'utf8')).trim(), connectionTimeoutMillis: 12000 });
await client.connect();
try {
  await client.query('SELECT pg_advisory_lock(hashtext($1))', ['academy.curriculum.' + source.slug]);
  const { rows: [target] } = await client.query('SELECT id,status FROM academy.courses WHERE slug=$1', [source.slug]);
  if (!target || !['draft', 'published'].includes(target.status)) throw new Error('Existing Digital Life Mastery course is required.');
  const parentId = await academyDriveStorage.folder();
  for (const unit of content) {
    await client.query('BEGIN');
    try {
      await client.query('SELECT id FROM academy.courses WHERE id=$1 FOR UPDATE', [target.id]);
      const { rows: [previous] } = await client.query(
        'SELECT module_id,lesson_id,assignment_id FROM academy.curriculum_import_items WHERE course_id=$1 AND item_key=$2',
        [target.id, unit.key]);
      let { module_id: moduleId, lesson_id: lessonId, assignment_id: assignmentId } = previous ?? {};
      if (!previous) {
        const { rows: [module] } = await client.query('SELECT id FROM academy.modules WHERE course_id=$1 AND position=$2', [target.id, unit.position]);
        if (!module) throw new Error('The original course outline is missing a module.');
        moduleId = module.id;
        await client.query('UPDATE academy.modules SET title=$2,description=$3,estimated_minutes=$4 WHERE id=$1',
          [moduleId, unit.title, unit.description, unit.estimatedMinutes]);
        const { rows: [lesson] } = await client.query(
          `INSERT INTO academy.lessons(module_id,position,title,instructions,instructions_html)
           SELECT $1,coalesce(max(position),0)+1,$2,$3,$4 FROM academy.lessons WHERE module_id=$1 RETURNING id`,
          [moduleId, unit.lesson.title, unit.lesson.text, unit.lesson.html]);
        lessonId = lesson.id;
        const { rows: [assignment] } = await client.query(
          `INSERT INTO academy.assignments(course_id,lesson_id,title,instructions,instructions_html,max_marks)
           VALUES($1,$2,$3,$4,$5,NULL) RETURNING id`, [target.id, lessonId, unit.assignment.title, unit.assignment.text, unit.assignment.html]);
        assignmentId = assignment.id;
        await client.query('INSERT INTO academy.curriculum_import_items(course_id,item_key,module_id,lesson_id,assignment_id) VALUES($1,$2,$3,$4,$5)',
          [target.id, unit.key, moduleId, lessonId, assignmentId]);
        await client.query('INSERT INTO academy.lesson_teaching_notes(lesson_id,notes,criteria,revision_script) VALUES($1,$2,$3,$4)',
          [lessonId, unit.tutorNotes, JSON.stringify(unit.assignment.criteria), unit.revisionScript]);
      }
      for (const file of unit.materials) {
        const { rows: [existing] } = await client.query('SELECT drive_file_id FROM academy.materials WHERE lesson_id=$1 AND name=$2 AND archived_at IS NULL',
          [lessonId, file.filename]);
        if (existing) {
          const metadata = await googleDrive.getMetadata(existing.drive_file_id);
          if (metadata.trashed || metadata.md5Checksum !== file.checksum) {
            throw new Error('Existing material differs. Review it before replacing.');
          }
          continue;
        }
        const importKey = createHash('sha256').update(target.id + ':' + unit.key + ':' + file.filename).digest('hex');
        const { files } = await googleDrive.listFiles({ parentId, appProperties: { academyImportKey: importKey } });
        const remote = files[0] || await googleDrive.uploadFile({
          name: file.filename, buffer: file.bytes, mimeType: file.mimeType, parentId, appProperties: { academyImportKey: importKey },
        });
        const metadata = await googleDrive.getMetadata(remote.id);
        if (metadata.trashed || metadata.md5Checksum !== file.checksum || Number(metadata.size) !== file.bytes.length) {
          throw new Error('Drive checksum failed for an imported resource.');
        }
        await client.query(
          `INSERT INTO academy.materials(id,lesson_id,drive_file_id,name,mime_type,size_bytes,uploaded_by,position)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [randomUUID(), lessonId, remote.id, file.filename, file.mimeType, file.bytes.length, actor, unit.materials.indexOf(file) + 1]);
      }
      await client.query('COMMIT');
      console.log(unit.title + ': lesson, assignment and resource checks passed.');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }
  if (target.status === 'draft') await client.query('UPDATE academy.courses SET title=$2,description=$3,estimated_minutes=1200 WHERE id=$1',
    [target.id, source.title, source.description]);
  console.log('Curriculum checks passed. Course visibility and publication status are unchanged.');
} finally {
  await client.end();
}
