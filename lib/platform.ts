// What the core needs from the host. Each entry (Cloudflare, Vercel, Node) builds one Platform and hands it to route().
export type Platform = {
  name: "cloudflare" | "vercel" | "node";
  /** Keeps work alive after the response. Without it, route() finishes the work before it answers. */
  wait?: (p: Promise<unknown>) => void;
  /** The address of the TCP peer, for a host that has no client IP header (Node). */
  remoteAddress?: string | null;
  /** The OIDC token of the host, for AWS web identity. */
  oidcToken?: () => string | null | Promise<string | null>;
};

export const CLOUDFLARE: Platform = { name: "cloudflare" };

type VercelContext = { waitUntil?: (p: Promise<unknown>) => void };

/** Vercel hands the OIDC token to the function as a header. The request context (the same one `@vercel/functions` reads) has waitUntil. */
export function vercelPlatform(req: Request, env: { VERCEL_OIDC_TOKEN?: string }): Platform {
  const ctx = (globalThis as { [k: symbol]: { get?: () => VercelContext } | undefined })[Symbol.for("@vercel/request-context")]?.get?.();
  return {
    name: "vercel",
    ...(ctx?.waitUntil && { wait: (p: Promise<unknown>) => ctx.waitUntil!(p) }),
    oidcToken: () => req.headers.get("x-vercel-oidc-token") ?? env.VERCEL_OIDC_TOKEN ?? null,
  };
}
