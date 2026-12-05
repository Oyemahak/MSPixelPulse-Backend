import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { studioFile } from '../../src/features/academy/studioDocuments.js';
import { createCertificatePdf, sampleCertificate } from '../../src/features/academy/certificatePdf.js';

const folder = process.argv[2];
if (!folder) throw new Error('Pass the local Digital Life Mastery materials folder.');
const source = JSON.parse(await readFile(join(folder, '.build', 'lesson-source.json'), 'utf8'));
const curriculum = JSON.parse(await readFile(join(folder, '.build', 'curriculum.json'), 'utf8'));
await mkdir(join(folder, 'materials'), { recursive: true });
for (const [index, item] of source.entries()) {
  const module = curriculum.modules[index];
  const slides = [
    { title: 'What you’ll be able to do', points: item.outcomes },
    ...item.lessons.map(([title, instruction, flow, practice]) => ({ title, points: [flow, instruction, practice] })),
    { title: 'Follow the demonstration', points: item.demo },
    { title: 'What to check if you get stuck', points: [item.mistake, 'Try the step again with a sample file.', 'Write down what happened before changing another setting.'] },
    { title: item.assignment, points: item.homework },
    { title: 'What finished work looks like', points: [item.example, 'Open your work once before submitting it.', 'Keep private details out of anything you share.'] },
  ];
  const handout = [
    'Learning goals', ...item.outcomes.map((line) => '• ' + line), '',
    ...item.lessons.flatMap(([title, instruction, flow, practice]) => [title, flow, instruction, 'Try it. ' + practice, '']),
    'Demonstration', ...item.demo.map((line, step) => (step + 1) + '. ' + line), '',
    'If you get stuck', item.mistake, '', 'Homework · ' + item.assignment,
    ...item.homework.map((line, step) => (step + 1) + '. ' + line), '', 'Example', item.example,
    '', 'Revision', module.revisionSummary, '', 'Further reading', ...item.sources.map(([label, url]) => label + '\n' + url),
  ].join('\n').replaceAll('→', ' > ').replaceAll('⌘', 'Command').replaceAll('⇧', 'Shift').replaceAll('✓', 'Done');
  const draft = { title: curriculum.title, modules: [{ title: module.title, slides, handout }] };
  for (const { filename } of module.materials) {
    const format = filename.split('.').at(-1);
    const artifact = await studioFile(draft, 0, format);
    await writeFile(join(folder, 'materials', filename), artifact.buffer);
  }
  console.log(module.title + ' · ' + (slides.length + 1) + ' slides and one PDF');
}
await writeFile(join(folder, 'Sample Certificate of Completion.pdf'), await createCertificatePdf(sampleCertificate));
