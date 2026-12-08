import { describe, expect, it, vi } from "vitest";
import { route } from "../lib/api.ts";
import { openD1 } from "./d1-shim.ts";
import { TOKEN } from "./helpers.ts";

const auth = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
const req = (path: string, init: RequestInit = {}) => new Request(`https://hub.test${path}`, init);

describe("route picks the database", () => {
  it("without a database it still serves /api/limits and answers 500 for the rest", async () => {
    expect((await route(req("/api/limits"), { ADMIN_TOKEN: TOKEN })).status).toBe(200);
    for (const path of ["/api/projects", "/api/feedback"]) {
      const res = await route(req(path, { headers: auth }), { ADMIN_TOKEN: TOKEN });
      expect([res.status, await res.json()]).toEqual([500, { error: "misconfigured" }]);
    }
  });

  it("uses the D1 binding when there is one, even when DATABASE_URL is set too", async () => {
    const env = { DB: openD1().d1, DATABASE_URL: "postgres://db.invalid/none", ADMIN_TOKEN: TOKEN };
    const created = await route(req("/api/projects", { method: "POST", headers: auth, body: JSON.stringify({ slug: "edge", name: "Edge" }) }), env);
    expect(created.status).toBe(201);
    const list = (await (await route(req("/api/projects", { headers: auth }), env)).json()) as { slug: string }[];
    expect(list.map((p) => p.slug)).toEqual(["edge"]);
    expect((await route(req("/api/projects", { method: "POST", headers: auth, body: JSON.stringify({ slug: "edge", name: "Again" }) }), env)).status).toBe(409);
  });
});

// A browser hides the status and body of an answer without CORS headers ("Failed to fetch"), so a web page could not show the reason.
describe("route: every answer of the submit route carries the CORS headers of the success path", () => {
  const post = { method: "POST", headers: { "x-project-key": "pbk_secret" }, body: "{}" };
  const cors = (res: Response) => ["access-control-allow-origin", "access-control-allow-methods", "access-control-allow-headers", "access-control-max-age"].map((h) => res.headers.get(h));
  const same = ["*", "POST, OPTIONS", "content-type, x-project-key, x-device-id", "86400"];

  it("500 misconfigured: no database", async () => {
    for (const path of ["/api/submit", "/api/submit/"]) {
      const res = await route(req(path, post), { ADMIN_TOKEN: TOKEN });
      expect([res.status, await res.json(), cors(res)]).toEqual([500, { error: "misconfigured" }, same]);
    }
  });

  it("the preflight is answered without a database", async () => {
    for (const path of ["/api/submit", "/api/submit/"]) {
      const res = await route(req(path, { method: "OPTIONS" }), {});
      expect([res.status, cors(res)]).toEqual([204, same]);
    }
  });

  it("500 internal error: the database fails; nothing of the request is logged", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const down = { prepare: () => { throw new Error("d1 down"); } } as unknown as D1Database;
    const res = await route(req("/api/submit", post), { DB: down });
    expect([res.status, await res.json(), cors(res)]).toEqual([500, { error: "internal error" }, same]);
    expect(JSON.stringify(log.mock.calls)).not.toContain("pbk_secret");
    log.mockRestore();
  });

  it("the other routes stay closed to other origins", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const down = { prepare: () => { throw new Error("d1 down"); } } as unknown as D1Database;
    for (const [env, path] of [[{}, "/api/feedback"], [{ DB: down }, "/api/feedback"], [{ DB: down }, "/api/submitted"]] as const) {
      expect((await route(req(path, { headers: auth }), env)).headers.get("access-control-allow-origin")).toBeNull();
    }
    vi.restoreAllMocks();
  });
});
