import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run, type Deps } from "../src/index.js";

function harness(handler: (url: string, init: RequestInit) => Response) {
  const dir = mkdtempSync(join(tmpdir(), "postbox-test-"));
  const out: string[] = [];
  const calls: { url: string; init: RequestInit }[] = [];
  const d: Deps = {
    fetch: (async (url: string, init: RequestInit) => { calls.push({ url, init }); return handler(url, init); }) as typeof fetch,
    env: { POSTBOX_URL: "https://hub.test/", POSTBOX_TOKEN: "tok" },
    out: (l) => out.push(l),
    configPath: join(dir, "cfg", "config.json"),
    tmp: dir,
  };
  return { d, out, calls };
}

const phones = [
  { id: 1, label: "iPhone; CPU iPhone OS 18_0", created_at: "2026-12-01T10:00:00.000Z", last_used_at: "2026-12-03T08:30:00.000Z", current: false },
  { id: 2, label: null, created_at: "2026-12-02T10:00:00.000Z", last_used_at: "2026-12-02T10:00:00.000Z", current: true },
];

describe("postbox device", () => {
  it("list prints one line per phone, the raw rows with --json, and says so when there are none", async () => {
    const h = harness(() => Response.json(phones));
    await run(["device", "list"], h.d);
    expect(h.calls[0].url).toBe("https://hub.test/api/devices");
    expect(h.out).toEqual([
      "   1  added 2026-12-01  last used 2026-12-03  iPhone; CPU iPhone OS 18_0",
      "   2  added 2026-12-02  last used 2026-12-02  -  (this one)",
    ]);
    await run(["device", "list", "--json"], h.d);
    expect(JSON.parse(h.out[2])).toEqual(phones);
    const none = harness(() => Response.json([]));
    await run(["device", "list"], none.d);
    expect(none.out).toEqual(["no phones signed in"]);
  });

  it("revoke deletes one phone by id", async () => {
    const h = harness(() => Response.json({ revoked: 7 }));
    await run(["device", "revoke", "7"], h.d);
    expect([h.calls[0].url, h.calls[0].init.method]).toEqual(["https://hub.test/api/devices/7", "DELETE"]);
    expect(h.out).toEqual(["#7 signed out"]);
    await expect(run(["device", "revoke"], h.d)).rejects.toThrow(/usage/);
  });

  it("a 403 prints the server's message and says the command needs the admin token", async () => {
    const h = harness(() => Response.json({ error: "forbidden for the agent token" }, { status: 403 }));
    await expect(run(["device", "list"], h.d)).rejects.toThrow("403 forbidden for the agent token: this command needs the admin token");
    await expect(run(["project", "add", "x", "X"], h.d)).rejects.toThrow(/^403 forbidden for the agent token/);
  });
});
