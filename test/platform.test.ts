import { afterEach, describe, expect, it, vi } from "vitest";
import vercel from "../api/index.ts";
import { vercelPlatform } from "../lib/platform.ts";

const REQUEST_CONTEXT = Symbol.for("@vercel/request-context");
const req = (headers: Record<string, string> = {}) => new Request("https://pb.test/api/limits", { headers });
afterEach(() => { delete (globalThis as Record<symbol, unknown>)[REQUEST_CONTEXT]; vi.unstubAllEnvs(); });

describe("vercelPlatform", () => {
  it("the OIDC token is the request header, else VERCEL_OIDC_TOKEN, else null", async () => {
    expect(await vercelPlatform(req({ "x-vercel-oidc-token": "from-header" }), { VERCEL_OIDC_TOKEN: "from-env" }).oidcToken!()).toBe("from-header");
    expect(await vercelPlatform(req(), { VERCEL_OIDC_TOKEN: "from-env" }).oidcToken!()).toBe("from-env");
    expect(await vercelPlatform(req(), {}).oidcToken!()).toBeNull();
  });

  it("wait is waitUntil of the Vercel request context, and there is none outside a request", () => {
    expect(vercelPlatform(req(), {}).name).toBe("vercel");
    expect(vercelPlatform(req(), {}).wait).toBeUndefined();
    const waitUntil = vi.fn();
    (globalThis as Record<symbol, unknown>)[REQUEST_CONTEXT] = { get: () => ({ waitUntil }) };
    const p = Promise.resolve();
    vercelPlatform(req(), {}).wait!(p);
    expect(waitUntil).toHaveBeenCalledWith(p);
    (globalThis as Record<symbol, unknown>)[REQUEST_CONTEXT] = { get: () => ({}) }; // a context without waitUntil
    expect(vercelPlatform(req(), {}).wait).toBeUndefined();
  });
});

describe("api/index.ts, the Vercel function", () => {
  it("answers a Web Request through route() with process.env", async () => {
    vi.stubEnv("DATABASE_URL", "");
    const res = await vercel.fetch(req());
    expect([res.status, await res.json()]).toMatchObject([200, { max_attachments: 4 }]);
    vi.stubEnv("ADMIN_TOKEN", "t");
    const closed = await vercel.fetch(new Request("https://pb.test/api/projects", { headers: { authorization: "Bearer t" } }));
    expect([closed.status, await closed.json()]).toEqual([500, { error: "misconfigured" }]); // no database in the environment
  });
});
