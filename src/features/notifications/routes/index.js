import { Router } from 'express';
import { requireAuth, requireSharedAuth } from '../../../middleware/auth.js';
import {
  getNotificationSettings,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  updateNotificationSettings,
} from '../controllers/notification.controller.js';

const router = Router();

router.get('/', requireSharedAuth, listNotifications);
router.patch('/read-all', requireSharedAuth, markAllNotificationsRead);
router.patch('/:notificationId/read', requireSharedAuth, markNotificationRead);
router.get('/settings/operational', requireAuth, getNotificationSettings);
router.patch('/settings/operational', requireAuth, updateNotificationSettings);

export default router;
