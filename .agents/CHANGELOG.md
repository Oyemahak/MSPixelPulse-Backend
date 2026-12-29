# Agent System Changelog

## 2026-12-29
- Daily health email: unreplied leads trigger an email only while they are less than seven days old (`recentlyUnreplied` in `src/features/leads/stats.js`). The older backlog stays in the counts and the admin portal but no longer sends a reminder every day. Failed checks and an unreadable Leads sheet still email the owner; `[MSP:LEAD]` emails for new inquiries are unchanged.

## 2026-12-15
- CDN caching (`src/lib/publicCache.js`): `GET /api/public/projects`, `/api/public/projects/:slug` and `/api/content/:kind` (public kinds `service`, `pricing`, `proof` only) send `public, max-age=0, s-maxage=300, stale-while-revalidate=3600` on 200 responses. Never on 404/errors, non-GET, or requests with `Authorization` or the `token` session cookie. Responses keep `Vary: Origin`; admin edits can take up to 5 minutes (plus the Sheets row-cache TTL) to show. Do not add the middleware to authenticated, Academy, admin, lead, user, invoice, file or testimonial routes.
- Abuse limits (in-memory, per warm instance): `POST /api/aurel-contact` 5 / 10 min per IP; blog subscriptions an extra 5 / hour; blog reaction and share endpoints (each emails the owner) an extra 20 / hour. Contact and blog-subscription confirmation emails go to a given address at most once per hour (`src/lib/recipientThrottle.js`, hashed addresses, plus a durable check against stored leads / the subscriber's confirmation expiry). Leads, subscriber rows and owner notifications are always kept.
- `POST /api/feedback` (`src/features/feedback/`): home-page feedback form, owner email only (visitor as Reply-To), honeypot `_hp`, 5 / 30 min per IP, length limits, dedupe on email + text. No confirmation email, no lead row, no Aurelion intake, no new Sheets structure.
- `GET /api/admin/leads/stats` (`src/features/leads/stats.js`): aggregate counts only (12 UTC months, source, type, status, service area, last 24 h, still "new" after one business day). TEST LEAD entries excluded with the frontend rule.
- Vercel Cron `0 13 * * *` → `GET /api/cron/daily-health` (`src/features/cron/dailyHealth.js`). Requires `Authorization: Bearer <CRON_SECRET>` (env var `CRON_SECRET`, Production and Preview; 401 when unset). Checks the home page, sitemap index and child sitemaps, robots.txt, BingSiteAuth.xml, the IndexNow key file and API health, plus lead counts. Emails the owner only on a failed check or unreplied leads; one email per UTC day (in-memory guard + NotificationLog dedupe key `daily-health:<date>`; a rare duplicate is possible across instances). `?dryRun=1` never emails.

## 2026-12-12
- Extended the lead pipeline with free-demo statuses (`under-review`, `demo-in-progress`, `demo-ready`, `preview-shared`, `consultation-requested`, `proposal-sent`, `converted`). `LEAD_STATUSES` in `src/models/Lead.js` is the single list; every previously stored value stays valid.
- Added optional Admin-only lead `notes` and `nextFollowUpAt` (a `YYYY-MM-DD` day). They must be sent together and are written only by an explicit Admin save, so the provider's automatic header append always produces the same two trailing `Leads` columns. Public lead creation and status-only updates never touch them.
- Sheet change (additive only): the first Admin follow-up save appends two header cells, `notes` and `nextFollowUpAt`, after the last existing column of row 1 in the `Leads` tab. No existing column is renamed, moved, or rewritten, and no other tab changes. The owner backs up the `Leads` tab (File → Make a copy, or a copy of the tab) before this release is deployed. Rollback: the previous release ignores the two extra columns; they can be left in place or deleted by hand after a backup.
- Lead `source` stays a free-text field (max 120). The Admin portal recognises `contact-page`, `pricing-plan-builder`, `free-demo-request` (legacy), `free-website-demo` and `website-audit`; no backend change is needed for new form sources. The forwarded console-intake payload (`src/lib/consoleIntake.js`) is unchanged: the Aurelion intake schema is strict, so `source`, `notes` and `nextFollowUpAt` are deliberately not forwarded.
- `GET /api/admin/leads` now accepts `limit` (default 250, maximum 1000) and reports `total`, `returned`, `limit`, and `truncated`.
- Added the client testimonial workflow: `POST /api/testimonials` (pending, consent required, honeypot, rate limited), `GET /api/testimonials` (approved and consented only, display fields only), and Admin `GET/PATCH /api/admin/testimonials`. Records live in the existing `SiteContent` tab as kind `testimonial`, outside the generic content routes. No new tab or column.
- Added the public free website audit: `POST /api/public/site-audit` (`src/features/siteAudit/`), a single-page first-pass audit that returns findings only and stores nothing. No new npm dependencies (Node built-ins only).
- SSRF policy lives in `netGuard.js` + `safeFetch.js`: http/https and default ports only, every DNS answer must be public unicast, the vetted address is pinned for the connection, redirects are re-validated per hop (max 4), 8 s per request, 25 s per audit, 1.5 MB decoded HTML cap, at most 12 follow-up requests. Test seams are constructor parameters only; there is no environment bypass.
- Abuse limits: 6 audits / 10 minutes per IP, per-host cooldown, concurrency cap, honeypot. In-memory limits are per warm instance.
- Tone rule for all audit copy (`checks.js`): report what was observed at its real severity; never estimate performance scores; optional `PAGESPEED_API_KEY` enables Google PageSpeed lab results.
- robots.txt matching is linear (KMP per wildcard piece) and the link-sample filter runs under a fixed work budget, so a hostile robots.txt cannot block the event loop. The robots.txt check judges the audited path for Googlebot and for `*` separately; a blocked root alone is not reported as "site blocked". IPv6 visitors are rate-limited per /64.
- The fetch/SSRF layer and check set were ported from the owner's Aurelion console audit engine and hardened for anonymous use (linear-time HTML scanning, regex-free robots matching).

## 2026-08-22
- Added first-class `PortalNotifications` and `Receipts` provider-backed records, central event fan-out, role-aware recipients/deep links, explicit read state, and Admin operational-email category settings.
- Added dedicated idempotent payment recording, stable payment/receipt identifiers, immutable snapshots, invoice-status reconciliation, retained void audit records, and private one-page Letter/A4 receipt PDFs.
- Added deterministic Gmail category subjects/headers and an idempotent exact-account label/filter provisioner that archives only managed category mail.
- Added focused notification, Gmail-filter, and PDF regression tests plus ten visual receipt fixtures.

## 2026-08-19
- Persisted payment stage, percentage, project value, due preset, configured payment methods, professional terms, closing copy, footer text, and page numbering without breaking legacy invoice `kind` values.
- Expanded production runtime verification to generate and relay-upload a PDF invoice, reload the exact custom 25% calculation, and confirm assigned-client visibility before complete cleanup.

## 2026-08-18
- Added the generated/uploaded invoice contract, configurable private defaults, optional-tax safety, payment/balance calculation, expanded statuses, and client-safe serialization requirements.
- Added persisted presence guidance for login, authenticated heartbeat, explicit logout, and normalized last-activity display.

## 2026-08-15
- Refreshed shared agent knowledge for the completed Google Sheets + Google Drive + Vercel production architecture.
- Recorded that MongoDB, Supabase, and Render are not production runtime providers.
- Added the verified disposable Admin/Developer/Client role CRUD baseline: 35 passed, 0 failed, full cleanup.
- Recorded centralized `requireAuth`, `/api/auth/me` alignment, `authVersion` invalidation, and fresh Users reread behavior for stale Vercel cache state.
- Added Google Sheets quota/cache guidance and bounded transient 429/502/503/504 handling for controlled test tooling.
- Retrained Database, Storage, Authentication/Security, API, Performance, QA, and Deployment specialist guidance.
- Updated Agent Roster so every specialist inherits Shared Context, Product Knowledge, and Production Architecture.

## 2026-07-11
- Created MSPixelPulse multi-agent operating system documentation.
- Added shared standards, specialist agents, workflows, checklists, templates, and knowledge protocol.
