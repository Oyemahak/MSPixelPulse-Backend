// src/lib/publicCache.js
//
// CDN caching for PUBLIC, read-only marketing data (published portfolio
// projects and the service/pricing/proof site content). Every other route
// stays uncached: Vercel adds `public, max-age=0, must-revalidate` and the
// response is a MISS on every request.
//
// - `s-maxage` lets the Vercel CDN keep a copy for 5 minutes and serve a stale
//   copy for up to 1 hour while it refreshes in the background. Vercel strips
//   `s-maxage` and `stale-while-revalidate` before the response reaches the
//   browser, so browsers still see `max-age=0` and always revalidate.
// - Only 200 responses get the header. 404s and errors are never cached.
// - Requests that carry a bearer token or the portal session cookie never set
//   it. (Vercel already refuses to cache requests with an Authorization
//   header; this is a second line.) The data does not depend on who asks, so a
//   signed-in visitor receiving a cached copy is safe.
// - CORS: responses carry `Vary: Origin` and a reflected
//   Access-Control-Allow-Origin. Vercel keys its cache on the headers listed in
//   Vary, so each allowed origin gets its own cached copy. This was checked on
//   a preview deployment before release (see the PR description).

export const PUBLIC_CDN_CACHE_CONTROL = 'public, max-age=0, s-maxage=300, stale-while-revalidate=3600';

function hasSessionCookie(req) {
  const header = String(req.headers?.cookie || '');
  if (!header) return false;
  return header.split(';').some((part) => part.trim().startsWith('token='));
}

/** True when this request may populate the shared CDN cache. */
export function isAnonymousRead(req) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if (req.headers?.authorization) return false;
  return !hasSessionCookie(req);
}

/**
 * Express middleware: when the handler answers 200 through res.json, mark the
 * response cacheable at the CDN. Mount it only on public read-only routes.
 */
export function cachePublicRead(req, res, next) {
  if (!isAnonymousRead(req)) return next();
  const json = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode === 200 && !res.get('Cache-Control')) {
      res.set('Cache-Control', PUBLIC_CDN_CACHE_CONTROL);
    }
    return json(body);
  };
  return next();
}
