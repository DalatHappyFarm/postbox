import { describe, expect, it } from "vitest";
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
