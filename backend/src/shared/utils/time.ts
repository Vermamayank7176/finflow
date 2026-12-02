/** UTC calendar day, 'YYYY-MM-DD'. Daily limits and summaries use UTC days. */
export const utcDay = (d = new Date()): string => d.toISOString().slice(0, 10);

export const startOfUtcDay = (d = new Date()): Date => new Date(`${utcDay(d)}T00:00:00.000Z`);

export const addMs = (d: Date, ms: number) => new Date(d.getTime() + ms);
export const addSeconds = (d: Date, s: number) => addMs(d, s * 1000);
export const addMinutes = (d: Date, m: number) => addMs(d, m * 60_000);
export const addHours = (d: Date, h: number) => addMs(d, h * 3_600_000);
export const addDays = (d: Date, days: number) => addMs(d, days * 86_400_000);

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Full-jitter exponential backoff. */
export const backoffMs = (attempt: number, baseMs = 50, maxMs = 2_000) =>
  Math.floor(Math.random() * Math.min(maxMs, baseMs * 2 ** attempt));
