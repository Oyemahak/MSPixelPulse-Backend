// src/features/testimonials/routes/admin.js
// Mounted inside the Admin router, which already applies requireAuth + requireRole('admin').
import { Router } from 'express';
import { listAdminTestimonials, updateAdminTestimonial } from '../controllers/testimonial.controller.js';

const router = Router();

router.get('/', listAdminTestimonials);
router.patch('/:testimonialId', updateAdminTestimonial);

export default router;
