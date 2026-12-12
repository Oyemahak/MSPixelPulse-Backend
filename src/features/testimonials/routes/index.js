// src/features/testimonials/routes/index.js
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { listPublicTestimonials, submitTestimonial } from '../controllers/testimonial.controller.js';

const router = Router();
const submissionLimiter = rateLimit({
  windowMs: 30 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many testimonial submissions. Please try again later.' },
});

// GET /api/testimonials — approved, consented testimonials only
router.get('/', listPublicTestimonials);
// POST /api/testimonials — stored as pending until an Administrator approves it
router.post('/', submissionLimiter, submitTestimonial);

export default router;
