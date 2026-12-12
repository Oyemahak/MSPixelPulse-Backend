import { AcademyError, transaction } from './database.js';
import { audit, requireLesson } from './content.js';
import { requireCourse } from './courses.js';
import { requireLessonProgression } from './progression.js';
import { httpsAcademyUrl } from './richText.js';
import { isVisualAsset } from './visualAssets.js';

// 'shortcuts' items use the label for the keys (for example "Command + Shift + 4") and the detail for what they do.
const listTypes = new Set(['walkthrough','checklist','comparison','summary','icons','diagram','shortcuts']);
const textTypes = new Set(['text','tip','warning','example','reveal','practice','heading','link']);
const imageTypes = new Set(['image','illustration']);
const diagramLayouts = new Set(['flow','hub','compare','transfer']);
// Minimum and maximum items for each list block.
const itemLimits = { comparison:[2,2], diagram:[2,6], icons:[2,12] };

function assetKey(value, required = false) {
  if (value == null || value === '') {
    if (required) throw new AcademyError(400, 'Choose an icon from the Academy library for each item.');
    return null;
  }
  if (!isVisualAsset(value)) throw new AcademyError(400, 'Choose an icon from the Academy library.');
  return value;
}

function text(value, max, { optional = false } = {}) {
  if (typeof value !== 'string' || value.length > max || (!optional && !value.trim())) {
    throw new AcademyError(400, 'Check the block’s title, text and item lengths.');
  }
  return value.trim();
}

export function validateLessonBlocks(blocks) {
  if (!Array.isArray(blocks) || blocks.length > 20) throw new AcademyError(400, 'Add up to 20 lesson blocks.');
  const safe = blocks.map((block) => {
    const { type, id } = block || {};
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) ||
        ![listTypes,textTypes,imageTypes].some((group) => group.has(type))) {
      throw new AcademyError(400, 'Choose a supported block type.');
    }
    const result = { id,type,title:text(block.title,100) };
    const icon = assetKey(block.icon);
    if (icon) result.icon = icon;
    if (listTypes.has(type)) {
      const [min,max] = itemLimits[type] ?? [1,8];
      if (!Array.isArray(block.items) || block.items.length < min || block.items.length > max) {
        throw new AcademyError(400, 'Check the number of items in the block.');
      }
      const iconRequired = type === 'icons' || type === 'diagram';
      result.items = block.items.map((item) => {
        const itemIcon = assetKey(item?.icon,iconRequired);
        return {
          label:text(item?.label,90),
          detail:text(item?.detail ?? '',400,{ optional:true }),
          ...(itemIcon ? { icon:itemIcon } : {}),
        };
      });
      if (type === 'diagram') {
        if (!diagramLayouts.has(block.layout)) throw new AcademyError(400, 'Choose a diagram layout.');
        result.layout = block.layout;
        const caption = text(block.body ?? '',300,{ optional:true });
        if (caption) result.body = caption;
      }
    } else {
      result.body = text(block.body ?? '',1200,{ optional:imageTypes.has(type) || type === 'heading' });
    }
    if (type === 'link') {
      result.url = httpsAcademyUrl(block.url);
      if (!result.url) throw new AcademyError(400, 'Enter a full HTTPS link.');
    }
    if (imageTypes.has(type)) {
      result.url = httpsAcademyUrl(block.url);
      if (!result.url) throw new AcademyError(400, 'Enter a full HTTPS image URL.');
      result.alt = text(block.alt,180);
    }
    if (type === 'illustration') {
      if (!Array.isArray(block.markers) || block.markers.length < 1 || block.markers.length > 5) {
        throw new AcademyError(400, 'Add between one and five image annotations.');
      }
      result.markers = block.markers.map((marker) => {
        const { x,y,label } = marker || {};
        if (![x,y].every((position) => Number.isFinite(position) && position >= 5 && position <= 95)) {
          throw new AcademyError(400, 'Use a position between 5 and 95 percent.');
        }
        return { x,y,label:text(label,150) };
      });
    }
    return result;
  });
  if (new Set(safe.map(({ id }) => id)).size !== safe.length) throw new AcademyError(400, 'Each block needs a unique identifier.');
  return safe;
}

export function registerLessonBlocks(router, database, handle) {
  const path = '/courses/:courseId/lessons/:lessonId/blocks';
  router.get(path, handle(async (req,res) => {
    const { courseId,lessonId } = req.params;
    const actor = req.academyActor;
    const result = await transaction(database(), async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const course = await requireCourse(client,actor,courseId);
      await requireLesson(client,courseId,lessonId);
      await requireLessonProgression(client,actor,course,lessonId);
      const { rows: [row] } = await client.query(
        'SELECT learning_blocks AS blocks,learning_blocks_version AS version FROM academy.lessons WHERE id=$1',[lessonId]);
      return row;
    });
    res.json(result);
  }));
  router.put(path, handle(async (req,res) => {
    const { courseId,lessonId } = req.params;
    const actor = req.academyActor;
    const { version } = req.body || {};
    const blocks = validateLessonBlocks(req.body?.blocks);
    if (!Number.isInteger(version) || version < 0) throw new AcademyError(400,'Reload the lesson blocks before saving.');
    const result = await transaction(database(), async (client) => {
      const course = await requireCourse(client,actor,courseId,{ edit:true,lock:true });
      if (course.status === 'archived') throw new AcademyError(409,'Reopen this course before editing the lesson.');
      await requireLesson(client,courseId,lessonId);
      const { rows: [row] } = await client.query(`UPDATE academy.lessons SET learning_blocks=$2,
        learning_blocks_version=learning_blocks_version+1 WHERE id=$1 AND learning_blocks_version=$3
        RETURNING learning_blocks AS blocks,learning_blocks_version AS version`,[lessonId,JSON.stringify(blocks),version]);
      if (!row) throw new AcademyError(409,'This lesson has newer blocks. Refresh before saving.');
      await audit(client,actor,courseId,'lesson.blocks_updated');
      return row;
    });
    res.json(result);
  }));
}
