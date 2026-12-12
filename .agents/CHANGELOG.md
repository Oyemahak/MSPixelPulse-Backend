# Agent System Changelog

## 2026-12-12
- Extended the lead pipeline with free-demo statuses (`under-review`, `demo-in-progress`, `demo-ready`, `preview-shared`, `consultation-requested`, `proposal-sent`, `converted`). `LEAD_STATUSES` in `src/models/Lead.js` is the single list; every previously stored value stays valid.
- Added optional Admin-only lead `notes` and `nextFollowUpAt` (a `YYYY-MM-DD` day). They must be sent together and are written only by an explicit Admin save, so the provider's automatic header append always produces the same two trailing `Leads` columns. Public lead creation and status-only updates never touch them.
- Sheet change (additive only): the first Admin follow-up save appends two header cells, `notes` and `nextFollowUpAt`, after the last existing column of row 1 in the `Leads` tab. No existing column is renamed, moved, or rewritten, and no other tab changes. The owner backs up the `Leads` tab (File → Make a copy, or a copy of the tab) before this release is deployed. Rollback: the previous release ignores the two extra columns; they can be left in place or deleted by hand after a backup.
- Lead `source` stays a free-text field (max 120). The Admin portal recognises `contact-page`, `pricing-plan-builder`, `free-demo-request` (legacy), `free-website-demo` and `website-audit`; no backend change is needed for new form sources. The forwarded console-intake payload (`src/lib/consoleIntake.js`) is unchanged: the Aurelion intake schema is strict, so `source`, `notes` and `nextFollowUpAt` are deliberately not forwarded.
- `GET /api/admin/leads` now accepts `limit` (default 250, maximum 1000) and reports `total`, `returned`, `limit`, and `truncated`.
- Added the client testimonial workflow: `POST /api/testimonials` (pending, consent required, honeypot, rate limited), `GET /api/testimonials` (approved and consented only, display fields only), and Admin `GET/PATCH /api/admin/testimonials`. Records live in the existing `SiteContent` tab as kind `testimonial`, outside the generic content routes. No new tab or column.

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
