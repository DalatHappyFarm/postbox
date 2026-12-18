import type { Platform } from "./platform.ts";

// Where each host puts the caller's address. Node has no header: it uses the TCP peer, unless CLIENT_IP_HEADER names one (behind a proxy).
const DEFAULT_HEADER = { cloudflare: "cf-connecting-ip", vercel: "x-real-ip", node: "" } as const;

/** The caller's address as text, or "unknown". `setting` is CLIENT_IP_HEADER. Only set it to a header that your own proxy writes: a client can send any other. */
export function clientIp(headers: Headers, platform: Platform, setting?: string): string {
  const name = setting?.trim().toLowerCase() || DEFAULT_HEADER[platform.name];
  let raw = name ? headers.get(name) : platform.remoteAddress;
  if (name === "x-forwarded-for") raw = raw?.split(",").pop() ?? null; // each proxy appends: the right-most address is the one that the nearest proxy saw
  const ip = raw?.trim();
  return ip && isIp(ip) ? ip : "unknown";
}

function isIp(ip: string): boolean {
  if (!ip.includes(":")) return /^(\d{1,3})(\.\d{1,3}){3}$/.test(ip) && ip.split(".").every((x) => Number(x) <= 255);
  return hextets(ip.toLowerCase().split("%")[0]) !== null;
}

/** The rate-limit key of a caller. IPv4 stays as it is, and so does an IPv4-mapped IPv6 address (as IPv4). Other IPv6 addresses become their /64, because one subscriber owns a whole /64. */
export function ipGroup(ip: string): string {
  if (!ip.includes(":")) return ip;
  const h = hextets(ip.toLowerCase().split("%")[0]);
  if (!h) return ip;
  if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff) return `${h[6] >> 8}.${h[6] & 255}.${h[7] >> 8}.${h[7] & 255}`;
  return `${h.slice(0, 4).map((x) => x.toString(16)).join(":")}::/64`;
}

/** The eight 16-bit groups of an IPv6 address (`::` and a dotted IPv4 tail expanded), or null when the text is not one. */
function hextets(ip: string): number[] | null {
  let s = ip;
  const dot = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (dot) {
    const o = dot.slice(1).map(Number);
    if (o.some((x) => x > 255)) return null;
    s = `${s.slice(0, dot.index)}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const part = (p = "") => (p === "" ? [] : p.split(":"));
  const [head, tail] = [part(halves[0]), part(halves[1])];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null; // "::" stands for at least one group
  const groups = [...head, ...new Array(Math.max(fill, 0)).fill("0"), ...tail];
  return groups.every((g) => /^[0-9a-f]{1,4}$/.test(g)) ? groups.map((g) => parseInt(g, 16)) : null;
}
