import { createPasswordLink } from './onboarding.js';
import { Router } from 'express';
import { requirePortalAuth } from '../../middleware/auth.js';
import { accountAccessState } from '../../lib/accountPolicy.js';
import { usersRepository } from '../../repositories/users.repository.js';
import { AcademyError, academyDatabase } from './database.js';
import { registerAssignments } from './assignments.js';
import { contentRouter } from './content.js';
import { registerMaterials, registerMediaStream } from './materials.js';
import { registerLessonBlocks } from './lessonBlocks.js';
import { registerOperations } from './operations.js';
import { registerStudentProfile } from './studentProfile.js';
import { registerGuidedLearning } from './guidedLearning.js';
import { certificateDelivery } from './certificateDelivery.js';
import { registerGeneration } from './generation.js';
import { registerStudioChat } from './studioChat.js';
import { addCourseMember, createCourse, duplicateCourse, listCourses, removeCourseMember, setCourseStatus, updateCourse } from './courses.js';

const handle = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function academyRouter({ authenticate = requirePortalAuth, users = usersRepository, database = academyDatabase, drive, generator, certificateMailer } = {}) {
  const router = Router();
  const delivery = certificateDelivery(users, certificateMailer);
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });
  // Media stream links carry their own short-lived grant, so they are answered before sign-in is required.
  registerMediaStream(router, database, handle, drive);
  router.use(authenticate);
  router.use((req, res, next) => {
    const user = req.user;
    const id = String(user._id || user.id);
    if (!['admin', 'student', 'tutor'].includes(user.role)) {
      return res.status(403).json({ message: 'Academy access required.' });
    }
    req.academyActor = { id, role: user.role };
    if (!['GET', 'HEAD'].includes(req.method) && !req.is('application/json')) {
      return res.status(415).json({ message: 'A JSON request body is required.' });
    }
    next();
  });

  router.post('/accounts/:userId/setup-link', handle(async (req, res) => {
    res.json(await createPasswordLink(database(), users, req.academyActor, req.params.userId));
  }));

  router.get('/courses', handle(async (req, res) => {
    res.json({ courses: await listCourses(database(), req.academyActor) });
  }));
  router.post('/courses', handle(async (req, res) => {
    res.status(201).json({ course: await createCourse(database(), req.academyActor, req.body) });
  }));
  router.post('/courses/:courseId/duplicate', handle(async (req, res) => {
    res.status(201).json({ course: await duplicateCourse(database(), req.academyActor, req.params.courseId) });
  }));
  router.put('/courses/:courseId', handle(async (req, res) => {
    res.json({ course: await updateCourse(database(), req.academyActor, req.params.courseId, req.body) });
  }));
  router.patch('/courses/:courseId/status', handle(async (req, res) => {
    res.json({ course: await setCourseStatus(database(), req.academyActor, req.params.courseId, req.body?.status) });
  }));
  for (const [path, kind] of [['enrollments', 'student'], ['tutors', 'tutor']]) {
    router.put('/courses/:courseId/' + path, handle(async (req, res) => {
      const actor = req.academyActor;
      if (actor.role !== 'admin') throw new AcademyError(403, 'Administrator access required.');
      const id = req.body?.userId;
      if (typeof id !== 'string' || !id.trim() || id.length > 128) throw new AcademyError(400, 'Select an existing account.');
      const member = await users.findById(id, { fresh: true });
      if (!accountAccessState(member).allowed || (member.role !== kind && !(kind === 'tutor' && member.role === 'admin'))) {
        throw new AcademyError(400, 'Select an active account with the required role.');
      }
      await addCourseMember(database(), actor, req.params.courseId, id, kind);
      res.status(204).end();
    }));
    router.delete('/courses/:courseId/' + path, handle(async (req, res) => {
      const id = req.body?.userId;
      if (typeof id !== 'string' || !id.trim() || id.length > 128) throw new AcademyError(400, 'Select an existing account.');
      await removeCourseMember(database(), req.academyActor, req.params.courseId, id, kind);
      res.status(204).end();
    }));
  }

  router.use(contentRouter({ database, handle, users, delivery }));
  registerAssignments(router, database, handle, drive, delivery);
  registerMaterials(router, database, handle, drive);
  registerLessonBlocks(router, database, handle);
  registerGeneration(router, database, handle, generator);
  registerStudioChat(router, database, handle, generator, drive);
  registerOperations(router, database, handle, users, delivery, drive);
  registerStudentProfile(router, database, handle, users);
  registerGuidedLearning(router, database, handle, users);

  router.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof AcademyError) return res.status(error.status).json({ message: error.message });
    if (error.code === '23505') return res.status(409).json({ message: 'This course URL is already in use.' });
    return res.status(503).json({ message: 'Academy data is temporarily unavailable.' });
  });
  return router;
}

export default academyRouter();
