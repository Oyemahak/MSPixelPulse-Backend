// src/features/users/routes/index.js

import {
  Router,
} from 'express';

import {
  requireSharedAuth,
} from '../../../middleware/auth.js';

import {
  upload,
  getMyProfile,
  updateMyProfile,
  heartbeatPresence,
  setMyAvatar,
  deleteMyAvatar,
} from '../controllers/profile.controller.js';

const router =
  Router();

router.get(
  '/me',
  requireSharedAuth,
  getMyProfile,
);

router.patch(
  '/me',
  requireSharedAuth,
  updateMyProfile,
);

router.post(
  '/me/presence',
  requireSharedAuth,
  heartbeatPresence,
);

router.post(
  '/me/avatar',
  requireSharedAuth,
  upload.single(
    'avatar',
  ),
  setMyAvatar,
);

router.delete(
  '/me/avatar',
  requireSharedAuth,
  deleteMyAvatar,
);

export default router;