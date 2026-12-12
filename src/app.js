// backend/src/app.js
import 'dotenv/config';
import express from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import morgan from 'morgan';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';

import { corsOptions } from './config/cors.js';
import apiRouter from './routes/index.js';
import { notFound, errorHandler } from './middleware/errorHandler.js';
import { healthPayload } from './lib/health.js';

const app = express();

// The hosting proxy (Vercel; previously Render) terminates TLS one hop before the Node service. Trust exactly
// that hop so express-rate-limit can safely resolve the visitor IP from
// X-Forwarded-For without accepting an arbitrary forwarded chain.
app.set('trust proxy', 1);

app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
}));

// ───────────────────────────────────────────────
// CORS first (reads from corsOptions in config/cors.js)
// ───────────────────────────────────────────────
app.use(cors(corsOptions));

// Body & cookies
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: (req) => req.path === '/me' || req.path === '/logout',
  message: { message: 'Too many authentication requests. Please try again later.' },
});
app.use('/api/auth', authLimiter);

// Dev logs (optional in production)
if (process.env.NODE_ENV !== 'production') {
  app.use(morgan('dev'));
}

// ───────────────────────────────────────────────
// Search engines: the API is not a website. Keep every API response out of
// search results with X-Robots-Tag, but do NOT block crawling in robots.txt —
// Googlebot must still be able to fetch public API data while it renders
// mspixelpulse.com pages.
// ───────────────────────────────────────────────
app.use((_req, res, next) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  next();
});

app.get('/robots.txt', (_req, res) => {
  res
    .type('text/plain')
    .send('# api.mspixelpulse.com is an API, not a website. Responses carry X-Robots-Tag: noindex.\n# Crawling stays allowed so search engines can render https://mspixelpulse.com pages.\nUser-agent: *\nAllow: /\n');
});

// ───────────────────────────────────────────────
// Root info
// ───────────────────────────────────────────────
app.get('/', (_req, res) => {
  res
    .type('text')
    .send('MSPixelPulse API is running. Try /health or /api/* endpoints.');
});

// ───────────────────────────────────────────────
// Health checks for both base and /api paths
// ───────────────────────────────────────────────
app.get('/health', (_req, res) => res.json(healthPayload()));

// ✅ IMPORTANT: add this one so frontend wake pings pass
app.get('/api/health', (_req, res) => res.json(healthPayload()));

// ───────────────────────────────────────────────
// All API routes (includes /auth, /contact, etc.)
// ───────────────────────────────────────────────
app.use('/api', apiRouter);

// ───────────────────────────────────────────────
// Error handlers
// ───────────────────────────────────────────────
app.use(notFound);
app.use(errorHandler);

export default app;
