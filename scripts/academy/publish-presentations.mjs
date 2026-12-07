import { createHash, randomUUID } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import pg from 'pg';
import { usersRepository } from '../../src/repositories/users.repository.js';
import { googleDrive } from '../../src/google/drive.js';
import { academyDriveStorage } from '../../src/features/academy/materials.js';

const [folder, mode, databasePath, backupPath] = process.argv.slice(2);
const pptx = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const pdf = 'application/pdf';
const checksum = (bytes) => createHash('md5').update(bytes).digest('hex');

async function readDecks() {
  const filenames = (await readdir(folder)).filter((name) => /^\d{2}-[a-z-]+\.pptx$/.test(name)).sort();
  if (filenames.length !== 10) throw new Error('This release requires all ten course presentations.');
  return Promise.all(filenames.map(async (name) => {
    const stem = name.slice(0, -5);
    const preview = stem + '-slides.pdf';
    const [source, slides] = await Promise.all([readFile(join(folder, name)), readFile(join(folder, preview))]);
    if (source.subarray(0, 2).toString() !== 'PK') throw new Error('Invalid PowerPoint source.');
    const document = await PDFDocument.load(slides);
    if (document.getPageCount() < 3 || document.getPages().some((page) => page.getWidth() / page.getHeight() < 1.7)) {
      throw new Error('A preview must contain landscape slides from the PowerPoint.');
    }
    return { key: stem.slice(3), files: [{ name, mimeType:pptx, bytes:source },{ name:preview, mimeType:pdf, bytes:slides }] };
  }));
}

async function uploadFile(file, courseId, parentId) {
  const md5 = checksum(file.bytes);
  const release = createHash('sha256').update(courseId + ':' + file.name + ':' + md5).digest('hex');
  const appProperties = { academyPresentationRelease: release };
  const { files } = await googleDrive.listFiles({ parentId, appProperties });
  const remote = files[0] || await googleDrive.uploadFile({
    name:file.name, buffer:file.bytes, mimeType:file.mimeType, parentId, appProperties,
  });
  const metadata = await googleDrive.getMetadata(remote.id);
  if (metadata.trashed || metadata.md5Checksum !== md5 || metadata.mimeType !== file.mimeType ||
    Number(metadata.size) !== file.bytes.length || !metadata.parents?.includes(parentId)) {
    throw new Error('Drive integrity check failed for ' + file.name);
  }
  return { name:file.name, size:file.bytes.length, driveId:remote.id, mimeType:file.mimeType };
}

async function currentMaterials(client, courseId, lessonId, lock) {
  // The join prevents a resolution for another course from entering the release.
  const { rows } = await client.query(`SELECT material.id,material.name,material.drive_file_id,material.mime_type,material.size_bytes,material.presentation_id
    FROM academy.curriculum_import_items item JOIN academy.materials material ON item.lesson_id=material.lesson_id
    WHERE item.course_id=$1 AND item.lesson_id=$2 AND material.drive_file_id IS NOT NULL AND material.archived_at IS NULL
      AND (material.mime_type=$3 OR (material.mime_type=$4 AND (
        (material.presentation_id IS NULL AND material.name ILIKE '%-slides.pdf')
        OR EXISTS (SELECT 1 FROM academy.materials deck WHERE deck.id=material.presentation_id AND deck.archived_at IS NULL)
      )))
    ORDER BY material.id${lock ? ' FOR UPDATE OF material' : ''}`, [courseId,lessonId,pptx,pdf]);
  if (rows.filter(({ mime_type }) => mime_type === pptx).length !== 1 ||
      rows.filter(({ mime_type }) => mime_type === pdf).length > 1) {
    throw new Error('Expected one editable PowerPoint and at most one rendered preview per module.');
  }
  return rows;
}

if (!folder || !['--dry-run','--apply'].includes(mode) || (mode === '--apply' && (!databasePath || !backupPath))) {
  throw new Error('Pass the private release folder, --dry-run or --apply, then a connection file and a new backup path for apply.');
}
const decks = await readDecks();
if (mode === '--dry-run') {
  console.log('Validated ten PowerPoint sources and ten landscape slide previews.');
  process.exit(0);
}

const owner = await usersRepository.findByEmail(process.env.SUPER_ADMIN_EMAIL);
if (owner?.role !== 'admin' || owner.accountStatus !== 'active') throw new Error('The active Academy owner is required.');
const actor = owner._id || owner.id;
const client = new pg.Client({ connectionString:(await readFile(databasePath,'utf8')).trim(), connectionTimeoutMillis:12000 });
await client.connect();
try {
  const { rows: [course] } = await client.query(
    "SELECT id FROM academy.courses WHERE slug='digital-life-mastery' AND visibility='private' AND status='published'");
  if (!course) throw new Error('The existing private course is required.');
  const { rows: units } = await client.query(
    'SELECT item_key,lesson_id FROM academy.curriculum_import_items WHERE course_id=$1', [course.id]);
  const lessons = new Map(units.map((row) => [row.item_key,row.lesson_id]));
  if (lessons.size !== decks.length || decks.some(({ key }) => !lessons.has(key))) {
    throw new Error('Presentation filenames must match registered course modules.');
  }

  const parentId = await academyDriveStorage.folder();
  const release = [];
  for (const { key, files } of decks) {
    const lessonId = lessons.get(key);
    release.push({
      lessonId,
      previous: await currentMaterials(client, course.id, lessonId, false),
      files: await Promise.all(files.map((file) => uploadFile(file, course.id, parentId))),
    });
  }
  await client.query('BEGIN');
  await client.query('SELECT id FROM academy.courses WHERE id=$1 FOR UPDATE',[course.id]);
  for (const { lessonId, previous } of release) {
    const current = await currentMaterials(client, course.id, lessonId, true);
    if (JSON.stringify(current) !== JSON.stringify(previous)) {
      throw new Error('A lesson file changed while uploading. Recheck material versions before applying.');
    }
  }
  await writeFile(backupPath, JSON.stringify({ courseId:course.id, release }, null, 2), { mode:0o600, flag:'wx' });
  for (const { lessonId, previous, files } of release) {
    const sourceId = previous.find(({ mime_type }) => mime_type === pptx).id;
    for (const { name, size, driveId, mimeType } of files) {
      const old = previous.find(({ mime_type }) => mime_type === mimeType);
      const presentationId = mimeType === pdf ? sourceId : null;
      if (old) {
        await client.query('UPDATE academy.materials SET name=$2,drive_file_id=$3,size_bytes=$4,presentation_id=$5 WHERE id=$1',
          [old.id,name,driveId,size,presentationId]);
      } else {
        await client.query(`INSERT INTO academy.materials(id,lesson_id,drive_file_id,name,mime_type,size_bytes,uploaded_by,presentation_id)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [randomUUID(),lessonId,driveId,name,mimeType,size,actor,presentationId]);
      }
    }
  }
  await client.query('INSERT INTO academy.audit_events(actor_id,course_id,action) VALUES($1,$2,$3)',
    [actor,course.id,'curriculum.presentations_released']);
  await client.query('COMMIT');
  console.log('Published ten private slide previews and updated ten staff PowerPoints. Previous files remain in Drive.');
} catch (error) {
  await client.query('ROLLBACK');
  console.error('Presentation release did not commit.', error.code || error.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
