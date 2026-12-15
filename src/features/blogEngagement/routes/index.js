import { Router } from "express";
import rateLimit from "express-rate-limit";
import { optionalAuth } from "../../../middleware/auth.js";
import {
  confirmSubscription,
  getEngagement,
  recordShare,
  removeReaction,
  setReaction,
  startSubscription,
  submitComment,
  unsubscribe,
} from "../controllers/blog.controller.js";

const router = Router();
const mutationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many engagement requests. Please try again later." },
});
const formLimiter = rateLimit({
  windowMs: 30 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many form submissions. Please try again later." },
});

// Subscriptions email the address that was typed in, so they get their own,
// tighter limit on top of the shared form limit.
export const subscriptionLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many subscription requests. Please try again later." },
});
// Every reaction change and share emails the owner. Real readers react or share
// a handful of times; this caps how many owner emails one IP can trigger.
export const ownerEmailEventLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many engagement requests. Please try again later." },
});

router.use(optionalAuth);
router.get("/subscriptions/confirm", confirmSubscription);
router.get("/subscriptions/unsubscribe", unsubscribe);
router.post("/subscriptions", subscriptionLimiter, formLimiter, startSubscription);
router.get("/:slug", getEngagement);
router.put("/:slug/reaction", ownerEmailEventLimiter, mutationLimiter, setReaction);
router.delete("/:slug/reaction", ownerEmailEventLimiter, mutationLimiter, removeReaction);
router.post("/:slug/comments", formLimiter, submitComment);
router.post("/:slug/shares", ownerEmailEventLimiter, mutationLimiter, recordShare);

export default router;
