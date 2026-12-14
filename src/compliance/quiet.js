// Quiet hours in the recipient's own time zone (TCPA: 8am-9pm local; some states are stricter, so
// the window comes from Admin settings). When the zone is unknown we use the strictest US window:
// a text may go only when it is inside the window in every US zone, Eastern to Hawaii.
export const US_ZONES = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu'];

export function localHour(ms, tz) {
  const h = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' }).format(new Date(ms));
  return Number(h) % 24;
}

export function validZone(tz) {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Allowed hours are [endHour, startHour): with defaults 21 and 8, 8:00-20:59 local. */
const inWindow = (hour, startHour, endHour) =>
  startHour > endHour ? hour >= endHour && hour < startHour : hour >= endHour || hour < startHour;

export function isQuiet(ms, tz, { startHour = 21, endHour = 8 } = {}) {
  const zones = validZone(tz) ? [tz] : US_ZONES;
  return zones.some((z) => !inWindow(localHour(ms, z), startHour, endHour));
}

/** Next moment (to the minute, searched in 15-minute steps up to 2 days) when sending is allowed. */
export function nextAllowed(ms, tz, opts) {
  if (!isQuiet(ms, tz, opts)) return ms;
  const step = 15 * 60_000;
  let t = Math.ceil(ms / step) * step;
  for (let i = 0; i < 2 * 96; i++, t += step) if (!isQuiet(t, tz, opts)) return t;
  return null; // window too narrow (misconfigured): callers drop instead of sending at night
}
