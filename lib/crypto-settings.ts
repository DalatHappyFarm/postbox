// Secrets of the mailbox settings (channel tokens, webhook URLs): AES-GCM with the instance key SETTINGS_KEY.
// Stored as { enc: base64(iv(12) + ciphertext) }. The authenticated data is the field path (secretPath), so a sealed
// value does not open in another field. No key rotation: a changed SETTINGS_KEY makes the stored secrets unreadable, so enter them again.
import { secretFields, secretPath, type Draft, type Pending, type Secret, type Settings } from "./settings.ts";

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const aad = (path: string) => new TextEncoder().encode(path);

/** The key from SETTINGS_KEY (base64 of 32 bytes: `openssl rand -base64 32`); null when it is missing or not valid. */
export async function settingsKey(raw: string | undefined): Promise<CryptoKey | null> {
  if (!raw) return null;
  try {
    const bytes = unb64(raw.trim());
    return bytes.length === 32 ? await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]) : null;
  } catch {
    return null;
  }
}

async function seal(key: CryptoKey, value: string, path: string): Promise<Secret> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(path) }, key, new TextEncoder().encode(value)));
  return { enc: b64(Uint8Array.from([...iv, ...sealed])) };
}

/** The value of a stored secret. `path` is secretPath(channel id, field). Throws a message without the value when the key or the data is wrong. */
export async function decryptSecret(keyB64: string | undefined, secret: Secret, path: string): Promise<string> {
  const key = await settingsKey(keyB64);
  if (!key) throw new Error("SETTINGS_KEY is not set");
  try {
    const bytes = unb64(secret.enc);
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: aad(path) }, key, bytes.slice(12)));
  } catch {
    throw new Error("cannot decrypt the secret");
  }
}

/** Seals every new secret of a validated document. Null when there is one and SETTINGS_KEY is missing or not valid. */
export async function sealSettings(draft: Draft, keyB64: string | undefined): Promise<Settings | null> {
  const key = await settingsKey(keyB64);
  const channels: Record<string, unknown>[] = [];
  for (const c of draft.notify.channels) {
    const out: Record<string, unknown> = { ...c };
    for (const f of secretFields(c.type)) {
      const v = out[f] as Secret | Pending | null;
      if (v && "plain" in v) {
        if (!key) return null;
        out[f] = await seal(key, v.plain, secretPath(c.id, f));
      }
    }
    channels.push(out);
  }
  return { ...draft, notify: { ...draft.notify, channels } } as Settings;
}
