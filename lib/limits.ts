// Every limit comes from Pages variables ([vars] in wrangler.toml); a missing or invalid value falls back to the default.
export const DEFAULTS = {
  MAX_ATTACHMENTS: 4,
  MAX_IMAGE_BYTES: 5_242_880,
  MAX_TOTAL_BYTES: 15_728_640,
  MAX_THUMB_BYTES: 65_536,
  MAX_TEXT: 4000,
  RATE_PER_DEVICE_HOUR: 20,
  RATE_PER_IP_HOUR: 100,
  RATE_PER_PROJECT_HOUR: 200,
  MAX_NEW_LETTERS: 1000,
} as const;

export type Limits = { -readonly [K in keyof typeof DEFAULTS]: number };

// MAX_TEXT is bounded by the database check (0002) and by the 64 KB body slack of the Content-Length guard.
const CEILING: Partial<Limits> = { MAX_TEXT: 10_000 };

/** Positive integers only (number or digit string); anything else, or above the ceiling, means the default. */
export function readLimits(env: Record<string, unknown>): Limits {
  const out = { ...DEFAULTS } as Limits;
  for (const k of Object.keys(DEFAULTS) as (keyof Limits)[]) {
    const raw = env[k];
    if (typeof raw !== "number" && !(typeof raw === "string" && /^\d{1,15}$/.test(raw.trim()))) continue;
    const n = Number(raw);
    if (Number.isSafeInteger(n) && n > 0 && n <= (CEILING[k] ?? Infinity)) out[k] = n;
  }
  return out;
}

/** The 413 message for images that break a limit, or null. `sizes` and `count` are for the images without the thumb. */
export const tooBig = (count: number, sizes: number[], thumb: number, L: Limits): string | null =>
  count > L.MAX_ATTACHMENTS ? "too many images"
  : sizes.some((n) => n > L.MAX_IMAGE_BYTES) ? "image too large"
  : sizes.reduce((a, n) => a + n, 0) > L.MAX_TOTAL_BYTES ? "images too large together"
  : thumb > L.MAX_THUMB_BYTES ? "thumb too large"
  : null;
