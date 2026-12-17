// The reporter and context values of a letter (`fields`, by form field key), checked against the mailbox form (lib/settings.ts).
// Pure, no I/O. public/widget/lib.js checks the same rules in the browser, so the reporter sees an error before anything is sent.
import { noteText, oneLine } from "./context.ts";
import type { FormField } from "./settings.ts";

export type Fields = Record<string, string>;
export type FieldsResult = { ok: Fields | null } | { status: number; error: string };

const MAX = { text: 200, email: 254, phone: 40, textarea: 2000 };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^(?=.*\d)[\d\s+\-()]+$/;
/** The fields that tell who sent a letter, for `access.allowAnonymous`. */
export const IDENTITY_KEYS = ["userId", "email", "name"];

/** Whether a cleaned, non-empty value suits the type of the field. */
function valueOk(f: FormField, v: string): boolean {
  switch (f.type) {
    case "email": return v.length <= MAX.email && EMAIL.test(v);
    case "phone": return v.length <= MAX.phone && PHONE.test(v);
    case "select": return !!f.choices?.includes(v);
    default: return v.length <= MAX[f.type];
  }
}

/**
 * The `fields` of a letter: only the keys of the form with a mode other than `hidden` stay, in the order of the form; the rest is dropped.
 * Each value is cleaned like the other text of a letter and checked by its type. `enforce` also applies `required` and `allowAnonymous` (a letter added by hand skips both).
 * Returns the kept values (null when none) or the status and the error message.
 */
export function checkFields(raw: unknown, form: FormField[], enforce: { anonymous: boolean } | null): FieldsResult {
  if (raw != null && (typeof raw !== "object" || Array.isArray(raw))) return { status: 400, error: "invalid fields" };
  const given = (raw ?? {}) as Record<string, unknown>;
  const kept: Fields = {};
  for (const f of form) {
    if (f.mode === "hidden") continue;
    const v = Object.hasOwn(given, f.key) ? given[f.key] : undefined;
    if (v != null && typeof v !== "string") return { status: 400, error: `invalid field: ${f.key}` };
    const s = v == null ? "" : (f.type === "textarea" ? noteText(v) : oneLine(v)).trim();
    if (!s) {
      if (enforce && f.mode === "required") return { status: 400, error: `missing field: ${f.key}` };
      continue;
    }
    if (!valueOk(f, s)) return { status: 400, error: `invalid field: ${f.key}` };
    kept[f.key] = s;
  }
  if (enforce && !enforce.anonymous && !IDENTITY_KEYS.some((k) => kept[k])) return { status: 403, error: "identify required" };
  return { ok: Object.keys(kept).length ? kept : null };
}
