import { publicOnboardingRouter } from '../features/academy/onboarding.js';
// backend/src/routes/index.js
import { Router } from "express";
import rateLimit from "express-rate-limit";

// Existing feature mounts
import authFeatureRoutes from "../features/auth/routes/index.js";
import { publicCertificateRouter } from '../features/academy/operations.js';
import academyRoutes from "../features/academy/routes.js";
import adminFeatureRoutes from "../features/admin/routes/index.js";
import projectFeatureRoutes from "../features/projects/routes/index.js";
import debugRoutes from "../features/debug/routes/index.js";
import {
  getPublicProject,
  listPublicProjects,
} from "../features/projects/controllers/project.controller.js";

// Chat & directory
import directoryRoutes from "./directory.js";
import dmRoutes from "./dm.js";
import roomsRoutes from "./rooms.js";

// Admin audit (optional)
import adminAuditRoutes from "./admin-audit.js";

// Files uploader + invoices (ensure these modules export their own base paths)
import filesRoutes from "./files.routes.js";
import invoiceRoutes from "./invoice.routes.js";

// NEW: user profile routes (avatar)
import userProfileRoutes from "../features/users/routes/index.js";
import leadRoutes from "../features/leads/routes/index.js";
import blogEngagementRoutes from "../features/blogEngagement/routes/index.js";
import contentRoutes from "./content.js";
import testimonialRoutes from "../features/testimonials/routes/index.js";
import supportRoutes from "../features/support/routes/index.js";
import notificationRoutes from "../features/notifications/routes/index.js";
import siteAuditRoutes from "../features/siteAudit/routes.js";

import { aurelContactHandler } from "../lib/aurelContact.js";
import { cachePublicRead } from "../lib/publicCache.js";
import { feedbackHandler, feedbackLimiter } from "../features/feedback/feedback.js";
import { dailyHealthHandler } from "../features/cron/dailyHealth.js";

const router = Router();

// Each accepted request makes an upstream intake call and emails the owner, so
// it is limited per IP like the other public forms (in-memory, per instance).
export const aurelContactLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests. Please try again later or email admin@mspixelpulse.com." },
});
router.post("/aurel-contact", aurelContactLimiter, aurelContactHandler());

// Home-page feedback form: owner notification only (see features/feedback).
router.post("/feedback", feedbackLimiter, feedbackHandler());

// Vercel Cron (vercel.json): owner-only daily health check, CRON_SECRET required.
router.get("/cron/daily-health", dailyHealthHandler());

// Auth
router.use("/auth", authFeatureRoutes);
router.use("/academy", publicCertificateRouter(), publicOnboardingRouter(), academyRoutes);

// Admin feature
router.use("/admin", adminFeatureRoutes);

// Projects (list/detail)
// Public portfolio data is CDN-cached on 200 only (see lib/publicCache.js).
router.get("/public/projects", cachePublicRead, listPublicProjects);
router.get("/public/projects/:slug", cachePublicRead, getPublicProject);
router.use("/projects", projectFeatureRoutes);

// Free website audit (public, rate limited; see features/siteAudit)
router.use("/public/site-audit", siteAuditRoutes);

// Directory + chat
router.use("/directory", directoryRoutes);
router.use("/dm", dmRoutes);
router.use("/rooms", roomsRoutes);

// Admin audit
router.use("/admin-audit", adminAuditRoutes);

// Other mounts
router.use(filesRoutes);
router.use(invoiceRoutes);

// NEW: users (me/avatar)
router.use("/users", userProfileRoutes);

// Public lead capture and blog engagement
router.use("/contact", leadRoutes);
router.use("/blog-engagement", blogEngagementRoutes);
router.use("/content", cachePublicRead, contentRoutes);
router.use("/testimonials", testimonialRoutes);
router.use("/support", supportRoutes);
router.use("/notifications", notificationRoutes);

// Debug maintenance routes are disabled unless ENABLE_DEBUG_ROUTES=true.
router.use("/debug", debugRoutes);

export default router;
