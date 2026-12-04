import { ensureSchema, getRuntimeEnv } from "../database";

export function clientIpFromRequest(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first.slice(0, 64);
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp.slice(0, 64);
  return "unknown";
}

/**
 * Checks whether a login key (e.g., `ip:...` or `email:...`) is currently locked out.
 */
export async function checkLoginLockout(keys: string[]): Promise<{
  blocked: boolean;
  retryAfterSeconds: number;
}> {
  const runtime = getRuntimeEnv();
  await ensureSchema(runtime.DB);
  const now = Date.now();
  let maxRetry = 0;

  for (const key of keys) {
    const row = await runtime.DB.prepare(
      "SELECT attempts, first_attempt_at, locked_until FROM auth_login_attempts WHERE key = ?",
    )
      .bind(key)
      .first<{
        attempts: number;
        first_attempt_at: string;
        locked_until: string | null;
      }>()
      .catch(() => null);

    if (row?.locked_until) {
      const lockMs = new Date(row.locked_until).getTime();
      if (Number.isFinite(lockMs) && lockMs > now) {
        maxRetry = Math.max(maxRetry, Math.ceil((lockMs - now) / 1000));
      }
    }
  }

  return { blocked: maxRetry > 0, retryAfterSeconds: maxRetry };
}

export type LoginFailureRule = string | { key: string; maxAttempts?: number };

/**
 * Records a failed login attempt and locks out after `maxAttempts` within `windowMs`.
 */
export async function recordLoginFailure(
  rules: LoginFailureRule[],
  defaultMaxAttempts = 5,
  windowMs = 15 * 60_000,
  lockoutMs = 15 * 60_000,
): Promise<void> {
  const runtime = getRuntimeEnv();
  await ensureSchema(runtime.DB);
  const windowSec = Math.max(1, Math.round(windowMs / 1000));
  const lockoutSec = Math.max(1, Math.round(lockoutMs / 1000));

  for (const rule of rules) {
    const key = typeof rule === "string" ? rule : rule.key;
    const maxAttempts =
      typeof rule === "string"
        ? defaultMaxAttempts
        : Math.max(1, Number(rule.maxAttempts ?? defaultMaxAttempts));

    // Atomic single-statement upsert prevents concurrent burst TOCTOU overwrites
    await runtime.DB.prepare(
      `INSERT INTO auth_login_attempts (key, attempts, first_attempt_at, locked_until)
       VALUES (
         ?,
         1,
         NOW(),
         CASE WHEN 1 >= ? THEN NOW() + (? * INTERVAL '1 second') ELSE NULL END
       )
       ON CONFLICT (key) DO UPDATE SET
         attempts = CASE
           WHEN auth_login_attempts.first_attempt_at + (? * INTERVAL '1 second') > NOW()
             THEN auth_login_attempts.attempts + 1
           ELSE 1
         END,
         first_attempt_at = CASE
           WHEN auth_login_attempts.first_attempt_at + (? * INTERVAL '1 second') > NOW()
             THEN auth_login_attempts.first_attempt_at
           ELSE NOW()
         END,
         locked_until = CASE
           WHEN (
             CASE
               WHEN auth_login_attempts.first_attempt_at + (? * INTERVAL '1 second') > NOW()
                 THEN auth_login_attempts.attempts + 1
               ELSE 1
             END
           ) >= ? THEN NOW() + (? * INTERVAL '1 second')
           ELSE NULL
         END`,
    )
      .bind(key, maxAttempts, lockoutSec, windowSec, windowSec, windowSec, maxAttempts, lockoutSec)
      .run()
      .catch(() => null);
  }
}

/**
 * Clears login failure counters after successful authentication.
 */
export async function clearLoginFailures(keys: string[]): Promise<void> {
  const runtime = getRuntimeEnv();
  await ensureSchema(runtime.DB);
  for (const key of keys) {
    await runtime.DB.prepare("DELETE FROM auth_login_attempts WHERE key = ?")
      .bind(key)
      .run()
      .catch(() => null);
  }
}

/**
 * Generic sliding-window rate limiter backed by PostgreSQL `api_rate_limits`.
 */
export async function consumeRateLimit(
  key: string,
  maxHits: number,
  windowSeconds: number,
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const runtime = getRuntimeEnv();
  await ensureSchema(runtime.DB);
  const winSec = Math.max(1, Math.round(windowSeconds));

  // Atomic single-statement upsert eliminates TOCTOU race under burst traffic
  const row = await runtime.DB.prepare(
    `INSERT INTO api_rate_limits (key, hits, window_start)
     VALUES (?, 1, NOW())
     ON CONFLICT (key) DO UPDATE SET
       hits = CASE
         WHEN api_rate_limits.window_start + (? * INTERVAL '1 second') > NOW()
           THEN api_rate_limits.hits + 1
         ELSE 1
       END,
       window_start = CASE
         WHEN api_rate_limits.window_start + (? * INTERVAL '1 second') > NOW()
           THEN api_rate_limits.window_start
         ELSE NOW()
       END
     RETURNING hits, window_start`,
  )
    .bind(key, winSec, winSec)
    .first<{ hits: number; window_start: string }>()
    .catch(() => null);

  const nextHits = Number(row?.hits || 1);
  if (nextHits > maxHits) {
    const startMs = row?.window_start ? new Date(row.window_start).getTime() : Date.now();
    const remaining = Math.max(1, Math.ceil((startMs + winSec * 1000 - Date.now()) / 1000));
    return { allowed: false, retryAfterSeconds: remaining };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}
