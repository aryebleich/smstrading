// Fixed-window rate limiter (one server, in memory). hit() returns false once a key is over its limit.
export function createRateLimiter({ now = Date.now } = {}) {
  const windows = new Map();
  let lastSweep = now();
  const sweep = (t) => {
    if (t - lastSweep < 60_000) return;
    lastSweep = t;
    for (const [k, w] of windows) if (w.reset < t) windows.delete(k);
  };
  return {
    hit(key, max, windowMs) {
      const t = now();
      sweep(t);
      const w = windows.get(key);
      if (!w || w.reset <= t) {
        windows.set(key, { n: 1, reset: t + windowMs });
        return true;
      }
      w.n += 1;
      return w.n <= max;
    },
    reset(key) {
      windows.delete(key);
    },
  };
}

/** Express middleware: limit requests per client IP (and optional extra key) for one route group. */
export function rateLimit(limiter, { name, max, windowMs, key = (req) => req.ip }) {
  return (req, res, next) => {
    if (limiter.hit(`${name}:${key(req)}`, max, windowMs)) return next();
    res.set('Retry-After', String(Math.ceil(windowMs / 1000)));
    return res.status(429).json({ error: 'Too many requests. Please wait a little and try again.' });
  };
}
