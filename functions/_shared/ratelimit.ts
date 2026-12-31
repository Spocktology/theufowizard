// Rate limiter using D1 — sliding window per IP.
// Returns true if the request is allowed, false if rate-limited.
// Fails open on D1 errors so real users aren't blocked by infrastructure hiccups.

interface RateLimitEnv {
  CASES_DB: D1Database;
}

/**
 * Check whether an IP is within the allowed rate limit.
 * @param env - Cloudflare env with D1 binding (CASES_DB)
 * @param ip - Client IP (from CF-Connecting-IP or X-Forwarded-For)
 * @param action - Action name (e.g. 'report', 'contact', 'upload')
 * @param maxRequests - Max requests allowed in the window
 * @param windowMs - Window duration in milliseconds (default: 1 hour)
 * @returns true if allowed, false if rate-limited
 */
export async function checkRateLimit(
  env: RateLimitEnv,
  ip: string,
  action: string,
  maxRequests: number,
  windowMs: number = 3600000,
): Promise<boolean> {
  if (!env?.CASES_DB || !ip) return true; // fail open if no D1 or no IP

  const now = Date.now();
  const windowStart = new Date(now - windowMs).toISOString();

  try {
    // Create table if not exists (idempotent)
    await env.CASES_DB.prepare(
      `CREATE TABLE IF NOT EXISTS rate_limits (
        ip TEXT NOT NULL,
        action TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (ip, action, created_at)
      )`
    ).run();

    // Count and record in one statement so parallel requests can't slip past the limit.
    // created_at must use the same ISO format as windowStart: they are compared as text,
    // and SQLite's datetime('now') ("YYYY-MM-DD HH:MM:SS") sorts before any same-day ISO value.
    // The random suffix keeps the primary key unique within the same millisecond.
    const createdAt = `${new Date(now).toISOString()}-${crypto.randomUUID()}`;
    const result = await env.CASES_DB.prepare(
      `INSERT INTO rate_limits (ip, action, created_at)
       SELECT ?1, ?2, ?3
       WHERE (SELECT COUNT(*) FROM rate_limits
              WHERE ip = ?1 AND action = ?2 AND created_at >= ?4) < ?5`
    ).bind(ip, action, createdAt, windowStart, maxRequests).run();

    return result.meta.changes > 0; // no row written = rate limited
  } catch (e) {
    // Fail open on errors — don't block real users because of a D1 hiccup
    console.error('Rate limit check failed:', e);
    return true;
  }
}

/** Extract client IP from Cloudflare request headers */
export function getClientIp(request: Request): string {
  return (
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'unknown'
  );
}
