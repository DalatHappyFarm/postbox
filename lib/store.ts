// The database as the handlers see it: one method per operation, plain JS values, no SQL. Two backends implement it:
// lib/store-pg.ts (Postgres, Neon) and lib/store-d1.ts (Cloudflare D1). Rows serialize to the same JSON on both: timestamps as
// ISO text with milliseconds (`2026-12-03T01:02:03.456Z`), ids as numbers, flags as booleans, arrays and objects parsed.
import type { Log, Mark, Step } from "./context.ts";
import type { Settings } from "./settings.ts";

export type Row = Record<string, any>;

/** A unique constraint refused the write (the slug of a mailbox). */
export class DbConflict extends Error {}
/** A check constraint or a trigger refused the value (too many labels, a duplicate in another project). */
export class DbInvalid extends Error {}

/** `settings` is parsed, with the defaults filled in (lib/settings.ts). */
export type Project = { id: number; slug: string; name: string; settings: Settings };
export type LetterInsert = {
  project_id: number; kind: string; text: string; screen: string | null; app_version: string | null; build: string | null; platform: string | null;
  device: string | null; os: string | null; locale: string | null; url: string | null; reporter_hash: string | null; source: "app" | "web";
  logs: Log[] | null; marks: Mark[] | null; trail: Step[] | null;
  /** The reporter and context values by form field key (lib/api.ts checks them against the mailbox form). */
  fields: Record<string, string> | null;
};
export type AttachmentInsert = { position: number; kind: string; r2_key: string; bytes: number; content_type: string };
/** Filters of the list. `priority` is "0" to "3" or "none"; the cursor is the last row of the previous page (`priority` only for sort=priority, 4 stands for not set). */
export type ListQuery = {
  project: string | null; statuses: string[] | null; kind: string | null; screen: string | null; build: string | null; priority: string | null;
  label: string | null; source: string | null; text: string | null; sort: "new" | "old" | "priority"; cursor: { priority: number | null; id: number } | null; limit: number;
};
export type Counts = { status: { status: string; n: number }[]; screen: { screen: string; n: number }[] };
/**
 * `undefined` leaves a field alone. `dup` is the letter it duplicates, or null to clear the pointer. `from`: change the letter only while it has this status.
 * `facts` sets facts_confirmed. Left alone, it is still cleared by a status other than ready and doing, and by a changed `note`.
 * `actor` is who writes: the database adds one event to the letter's thread when the status, `note` or `agent_note` really changes (see db/migrations/0017).
 */
export type LetterPatch = { actor: "owner" | "agent"; status: string | null; note?: string | null; agent_note?: string | null; priority?: number | null; labels?: string[]; dup?: number | null; from?: string; facts?: boolean };
export type BulkPatch = { status?: string; priority?: number | null; add: string[]; remove: string[] };

export type Store = {
  projectByKey(key: string): Promise<Project | null>;
  projectBySlug(slug: string): Promise<{ id: number; slug: string } | null>;
  /** Submits in the last `ageMs`, by device, by address and by mailbox. */
  rateCounts(reporter: string, ip: string, projectId: number, ageMs: number): Promise<{ device: number; ip: number; project: number }>;
  logSubmit(projectId: number, reporter: string, ip: string): Promise<void>;
  /**
   * Housekeeping, at most `limit` letters per kind of work: drops submit log rows older than `logAgeMs`, deletes closed letters not
   * touched for the closedLetterRetentionDays of their mailbox, and picks letters older than its imageRetentionDays whose images are not
   * deleted yet. `closedAgeMs` and `imageAgeMs` are the ages for a mailbox whose settings hold no valid value. `keys` are the R2 objects
   * to delete; `purged` are the picked letters, to hand to `markPurged` once that delete worked.
   */
  prune(p: { logAgeMs: number; closedAgeMs: number; imageAgeMs: number; limit: number }): Promise<{ keys: string[]; purged: number[] }>;
  /** Records that the images of these letters are deleted from R2 (the rows stay, so a brief shows the images as gone). */
  markPurged(ids: number[]): Promise<void>;
  insertLetter(l: LetterInsert): Promise<number>;
  /** Writes the attachment rows and sets thumb_key and attachment_count in one step. */
  attachImages(id: number, images: AttachmentInsert[], thumbKey: string | null): Promise<void>;
  deleteLetter(id: number): Promise<void>;
  /** One page of letters (`limit` rows as given) and, when asked, the facet counts of the same project, kind and search. */
  list(q: ListQuery, withCounts: boolean): Promise<{ rows: Row[]; counts: Counts | null }>;
  /** The full letter with marks, logs, trail, `fields`, attachments, its duplicates and its `events` (the thread, oldest first, the last 200); null when it does not exist. */
  letter(id: number): Promise<Row | null>;
  /** What the duplicate rules need: the letter, the one it would point at, and whether others already point at the letter. */
  duplicateCheck(id: number, target: number): Promise<{ me: Row | null; target: Row | null; meHasDups: boolean }>;
  /** False when the letter does not exist (or, with `p.from`, has another status). Throws DbInvalid when a check refuses the value. */
  patch(id: number, p: LetterPatch): Promise<boolean>;
  /** Ready to In progress in one statement (an agent event); `status` is the current status when it was not claimed (null: no such letter). */
  claim(id: number): Promise<{ claimed: boolean; status: string | null }>;
  /** Updates every id or none (an owner event per letter whose status changes); returns how many rows changed (less than ids.length means some do not exist). Throws DbInvalid for too many labels. */
  bulk(ids: number[], p: BulkPatch): Promise<number>;
  /** Deletes every id or none (n is 0 then). `freed` duplicates go back to new; `keys` are the R2 objects of the deleted letters. */
  deleteLetters(ids: number[]): Promise<{ n: number; freed: number; keys: string[] }>;
  /** Mailboxes with their `counts` by status (null or {} when empty), oldest first. */
  projects(): Promise<Row[]>;
  attachmentKey(id: number, position: number): Promise<{ r2_key: string; content_type: string } | null>;
  thumbKey(id: number): Promise<string | null>;
  prunePairs(): Promise<void>;
  /** Stores the hash of a code valid for `ttlMs`; returns when it expires. */
  newPair(codeHash: string, ttlMs: number): Promise<string>;
  /** Deletes the code; true when it existed and had not expired. */
  claimPair(codeHash: string): Promise<boolean>;
  /** Stores the hash of a phone's token; `label` is what the dashboard shows for it. */
  newDevice(tokenHash: string, label: string | null): Promise<void>;
  /** The id of the phone that holds this token, or null; sets its last_used_at when that is older than `touchAfterMs`. */
  deviceSeen(tokenHash: string, touchAfterMs: number): Promise<number | null>;
  /** Signed-in phones, oldest first; never the token hash. */
  devices(): Promise<Row[]>;
  /** Signs the phone out; false when it does not exist. */
  deleteDevice(id: number): Promise<boolean>;
  /** Writes the allowed_origins column and settings.access.allowedOrigins together. */
  setOrigins(slug: string, origins: string[]): Promise<Row | null>;
  /** The mailbox's settings as stored (secrets still sealed), defaults filled in; null when the mailbox does not exist. */
  settings(slug: string): Promise<Settings | null>;
  /** Replaces the document, and the allowed_origins column with its origins; false when the mailbox does not exist. */
  setSettings(slug: string, doc: Settings): Promise<boolean>;
  /** Throws DbConflict when the slug exists. */
  createProject(slug: string, name: string, publicKey: string): Promise<void>;
  /** Takes the notification slot of a mailbox when none was taken in the last `quietMs`. */
  claimNotify(projectId: number, quietMs: number): Promise<boolean>;
  unreadCount(projectId: number): Promise<number>;
  /** An owner decision: status (and the note, when given) in one statement; returns the status before, or null when the letter is gone. A decision (`note`) or a status other than ready and doing clears facts_confirmed. */
  setStatus(id: number, status: string, note?: string): Promise<string | null>;
  /** The oldest unread letter with the number of unread letters, or null. */
  nextUnread(): Promise<Row | null>;
};

export const likeEscape = (s: string) => s.replace(/[\\%_]/g, "\\$&");

/** The result of `prune`: `rows` are letters to purge (id, thumb_key, and one r2_key per attachment, from a left join); `closedKeys` are the images of the letters it deleted. */
export function collectImages(closedKeys: string[], rows: Row[]): { keys: string[]; purged: number[] } {
  const keys = new Set(closedKeys);
  for (const r of rows) for (const k of [r.thumb_key, r.r2_key]) if (k) keys.add(k);
  return { keys: [...keys], purged: [...new Set<number>(rows.map((r) => r.id))] };
}
