import { describe as group, expect, it } from "vitest";
import vm from "node:vm";
import { boxBetween, buildMeta, cleanUrl, cssPath, fieldName, frameOf, holds, holdsInput, MAX_MARKS, placeBadges, DEFAULT_LIMITS, describe, errorKey, errText, logsForSend, openingTag, pushLog, shortName, TRAIL_MAX, FAB_REST, initialFab, isDrag, isStagingHost, normalizeScreen, pickLang, readLimits, resizeDims, sendTimeout, showButton, slotsLeft, thumbFits, snapFab, STRINGS, testerFlag, MAX_HIDES, overlaps, styleSummary, makePhotos, FIXED_MASK, maskList, matchesMask, holdsMask, maskedElements, LOG_CEILING, readDiagnostics, logEnabled, trimLogs, fitLog, requestId, requestEntry,
  NO_CONFIG, readConfig, withStrings, fieldLabel, cleanIdentity, cleanContext, mergeContext, fieldText, fieldProblem, planFields, fieldProblems, fieldsToSend, problemKey, serverFieldProblem, needsIdentity, serverOrigin } from "../public/widget/lib.js";
import { checkFields } from "../lib/fields.ts";
// Fake tokens built from parts, so secret scanners do not flag a literal token in the source.
const FAKE_JWT = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxIn0", "c2lnbmF0dXJl"].join(".");
const SHORT_JWT = ["eyJhbGciOiJIUzI1NiJ9", "abc", "def"].join(".");

const LANGS = Object.keys(STRINGS) as (keyof typeof STRINGS)[];

const UA = {
  macChrome: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  macSafari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  iphoneChrome: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.6723.90 Mobile/15E148 Safari/604.1",
  android: "Mozilla/5.0 (Linux; Android 14; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36",
  zalo: "Mozilla/5.0 (Linux; Android 13; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Mobile Safari/537.36 Zalo android/12345 ZaloTheme/light",
  edge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.2849.68",
  firefox: "Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0",
  coccoc: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) coc_coc_browser/130.0.0 Chrome/124.0.0.0 CocCoc/130.0.0 Safari/537.36",
};

group("web widget helpers", () => {
  it("shows the button on development, preview and staging hosts, or in tester mode", () => {
    for (const h of ["localhost", "127.0.0.1", "[::1]", "shop.localhost", "site.test", "mac.local", "192.168.1.20", "10.0.0.5", "172.20.1.1",
      "abc123.my-site.pages.dev", "my-site.vercel.app", "x.netlify.app", "api.me.workers.dev", "staging.example.com", "dev.example.com", "preview-42.example.com", "qa.shop.vn"])
      expect(isStagingHost(h), h).toBe(true);
    for (const h of ["example.com", "www.shop.vn", "developer.example.com", "testimonials.example.com", "172.32.0.1", "8.8.8.8", ""])
      expect(isStagingHost(h), h).toBe(false);
    expect(showButton("auto", "example.com", null)).toBe(false);
    expect(showButton("auto", "example.com", true)).toBe(true);
    expect(showButton(undefined, "localhost", null)).toBe(true);
    expect(showButton("never", "localhost", true)).toBe(false);
    expect(showButton("always", "example.com", false)).toBe(true);
  });

  it("hides the button for a tester who switched it off, on staging hosts too", () => {
    expect(showButton("auto", "localhost", false)).toBe(false);
    expect(showButton("auto", "staging.example.com", false)).toBe(false);
    expect(showButton(undefined, "localhost", undefined)).toBe(true);
  });

  it("turns tester mode on and off from ?feedback and keeps the stored value otherwise", () => {
    expect([testerFlag("?feedback", false), testerFlag("?a=1&feedback=1", false), testerFlag("?feedback=on", false)]).toEqual([true, true, true]);
    expect([testerFlag("?feedback=0", true), testerFlag("?feedback=off", true), testerFlag("?feedback=FALSE", true)]).toEqual([false, false, false]);
    expect([testerFlag("", true), testerFlag("?x=1", false), testerFlag(undefined, true)]).toEqual([true, false, true]);
    expect([testerFlag("", null), testerFlag("?x=1", undefined), testerFlag("?feedback=off", null)]).toEqual([null, null, false]);
  });

  it("tells a click from a drag and docks a dropped button to the nearest side at the same height", () => {
    expect([isDrag(0, 0), isDrag(6, 7), isDrag(8, 7), isDrag(0, -11)]).toEqual([false, false, true, true]);
    expect(snapFab(100, 300, 1000, 800)).toEqual({ side: "left", y: 0.375 });
    expect(snapFab(501, 300, 1000, 800)).toEqual({ side: "right", y: 0.375 });
    expect(snapFab(900, -40, 1000, 800)).toEqual({ side: "right", y: 0 });
    expect(snapFab(900, 900, 1000, 800)).toEqual({ side: "right", y: 1 });
    expect(snapFab(10, 123, 390, 844)).toEqual({ side: "left", y: 0.146 });
    expect(snapFab(10, 10, 390, 0)).toEqual({ side: "left", y: FAB_REST });
  });

  it("starts where the tester left the button, else on the data-position side at the default height", () => {
    expect(initialFab('{"side":"left","y":0.3}', undefined)).toEqual({ side: "left", y: 0.3 });
    expect(initialFab('{"side":"right","y":0.9}', "left")).toEqual({ side: "right", y: 0.9 });
    expect(initialFab(null, undefined)).toEqual({ side: "right", y: FAB_REST });
    expect(initialFab(null, "left")).toEqual({ side: "left", y: FAB_REST });
    for (const bad of ["", "nope", "null", "[]", '{"side":"top","y":0.5}', '{"side":"left","y":2}', '{"side":"left","y":"0.5"}', '{"side":"left"}'])
      expect(initialFab(bad, "left"), bad).toEqual({ side: "left", y: FAB_REST });
  });

  it("cleans the address: no credentials, secrets redacted, fragment only for #/ routes, no feedback switch", () => {
    expect(cleanUrl("https://user:pw@example.com/checkout?step=2&token=abc&utm_source=zalo#section")).toBe("https://example.com/checkout?step=2&token=redacted&utm_source=zalo");
    expect(cleanUrl("https://shop.vn/reset?email=a%40b.c&reset_code=9&apiKey=a&accessToken=b&X-Amz-Signature=s&promocode=SALE&keyword=ao")).toBe("https://shop.vn/reset?email=redacted&reset_code=redacted&apiKey=redacted&accessToken=redacted&X-Amz-Signature=redacted&promocode=SALE&keyword=ao");
    expect(cleanUrl("https://app.vn/?feedback&q=ao+dai")).toBe("https://app.vn/?q=ao+dai");
    expect(cleanUrl("https://app.vn/#/orders/12?access_token=x&tab=items")).toBe("https://app.vn/#/orders/12?access_token=redacted&tab=items");
    expect(cleanUrl("https://app.vn/#!/home")).toBe("https://app.vn/#!/home");
    expect(cleanUrl("https://app.vn/cb#access_token=secret&state=1")).toBe("https://app.vn/cb");
    expect(cleanUrl("https://app.vn/#//")).toBe("https://app.vn/#//"); // a route starting with // once threw, inside the page's own history calls
    expect(cleanUrl("not a url")).toBeNull();
    expect(cleanUrl("https://a.vn/" + "x".repeat(3000))!.length).toBe(2000);
  });

  it("redacts query names that look secret, with or without separators, but not look-alikes", () => {
    const names = ["reset", "invite", "magic", "link", "magic_link", "magic-link", "sessionid", "sessionId", "session_id", "sid", "credential", "X-Amz-Credential", "hash", "nonce", "state", "otp", "otp_code", "jwt", "auth", "authToken", "ticket", "sig",
      "accesstoken", "refresh_token", "idToken", "apikey", "api-key", "password", "passwd", "user[email]", "useremail", "client_secret", "oobCode"];
    for (const k of names) expect(cleanUrl(`https://a.test/x?${encodeURIComponent(k)}=v1`), k).toBe(`https://a.test/x?${new URLSearchParams({ [k]: "redacted" })}`);
    for (const k of ["linkedin", "hashtag", "keyword", "promocode", "utm_source", "estate", "authority", "mystate", "q", "page", "t", "reference", "sort"]) expect(cleanUrl(`https://a.test/x?${k}=v1`), k).toBe(`https://a.test/x?${k}=v1`);
    expect(cleanUrl("https://a.test/x?a=1&reset=2&a=3&reset=4")).toBe("https://a.test/x?a=1&reset=redacted&a=3");
  });

  it("redacts query values that look like an email address, a JWT or a long random token, whatever the name", () => {
    const jwt = FAKE_JWT;
    expect(cleanUrl(`https://a.test/x?q=john%40example.com&next=${jwt}&r=Kf93LmQp0Zx7TnV2aB8c&b=Bearer+${jwt}&c=9f2c1a7be44d0a1c3f5e&d=aB3-dE5_fG7hJ9kL1mN3pQ`))
      .toBe("https://a.test/x?q=redacted&next=redacted&r=redacted&b=redacted&c=redacted&d=redacted");
    expect(cleanUrl("https://a.test/x?q=ao+dai&city=da-lat&n=12&uuid=3f2b8c1e-9d4a-4b7e-8c2d-1a2b3c4d5e6f&ref=a@b&note=email+me&v=1.2.3")).toBe("https://a.test/x?q=ao+dai&city=da-lat&n=12&uuid=3f2b8c1e-9d4a-4b7e-8c2d-1a2b3c4d5e6f&ref=a%40b&note=email+me&v=1.2.3");
  });

  it("replaces a path segment that looks like a secret with :id and keeps slugs, numbers and UUIDs", () => {
    const jwt = SHORT_JWT;
    expect(cleanUrl("https://a.test/reset-password/9f2c1a7be44d0a1c3f5e?next=/home")).toBe("https://a.test/reset-password/:id?next=%2Fhome");
    expect(cleanUrl(`https://a.test/auth/callback/${jwt}`)).toBe("https://a.test/auth/callback/:id");
    expect(cleanUrl("https://a.test/share/Kf93LmQp0Zx7TnV2aB8c")).toBe("https://a.test/share/:id");
    expect(cleanUrl("https://a.test/s/aB3-dE5_fG7hJ9kL1mN3pQ/x")).toBe("https://a.test/s/:id/x");
    expect(cleanUrl("https://a.test/users/jane%40example.com/edit")).toBe("https://a.test/users/:id/edit");
    expect(cleanUrl("https://a.test/r/01HZX3J5K8M9N2P4Q6R7S8T9V0")).toBe("https://a.test/r/:id");
    for (const ok of ["/reset-password", "/order-history", "/blog/top-10-homestay-da-lat-2024", "/blog/Top-10-Homestay-Da-Lat-2024", "/orders/12345", "/u/3f2b8c1e-9d4a-4b7e-8c2d-1a2b3c4d5e6f/settings", "/s%E1%BA%A3n-ph%E1%BA%A9m/ca-phe", "/static/chunk-3f9a1b2c4d5e6f7a8b9c.js", "/v1.2.3/docs"])
      expect(cleanUrl(`https://a.test${ok}`), ok).toBe(`https://a.test${ok}`);
  });

  it("cleans the path and the query of a #/ route too, and still drops any other fragment", () => {
    expect(cleanUrl("https://a.test/#/reset/9f2c1a7be44d0a1c3f5e?token=abc&tab=1")).toBe("https://a.test/#/reset/:id?token=redacted&tab=1");
    expect(cleanUrl("https://a.test/#!/orders/12?invite=x&sessionid=y")).toBe("https://a.test/#!/orders/12?invite=redacted&sessionid=redacted");
    for (const frag of ["#access_token=abc&state=1", `#id_token=${SHORT_JWT}`, "#state=x&code=y", "#token=abc", "#reviews"]) expect(cleanUrl(`https://a.test/cb${frag}`), frag).toBe("https://a.test/cb");
  });

  it("sends no address for mailto:, tel: or anything that is not http(s), so an href cannot carry one", () => {
    for (const u of ["mailto:jane@example.com", "tel:+84901234567", "javascript:void(0)", "data:text/plain,hi", "blob:https://a.test/3f2b8c1e"]) expect(cleanUrl(u), u).toBeNull();
  });

  it("names the screen after the path with ids folded, so letters group by page", () => {
    expect(normalizeScreen("/")).toBe("/");
    expect(normalizeScreen("/orders/12345/")).toBe("/orders/:id");
    expect(normalizeScreen("/u/3f2b8c1e-9d4a-4b7e-8c2d-1a2b3c4d5e6f/settings")).toBe("/u/:id/settings");
    expect(normalizeScreen("/p/65a1f0c2e4b0a1b2c3d4e5f6")).toBe("/p/:id");
    expect(normalizeScreen("/r/01HZX3J5K8M9N2P4Q6R7S8T9V0")).toBe("/r/:id");
    expect(normalizeScreen("/doc/aB3dE5fG7hJ9kL1mN3pQ")).toBe("/doc/:id");
    expect(normalizeScreen("/blog/top-10-homestay-da-lat-2024")).toBe("/blog/top-10-homestay-da-lat-2024");
    expect(normalizeScreen("/blog/deadline")).toBe("/blog/deadline");
    expect(normalizeScreen("/s%E1%BA%A3n-ph%E1%BA%A9m/ca-phe")).toBe("/sản-phẩm/ca-phe");
    expect(normalizeScreen("/bad%E0%A4%A")).toBe("/bad%E0%A4%A");
    expect(normalizeScreen("/app/", "#/orders/9?tab=1")).toBe("/app/orders/:id");
    expect(normalizeScreen("/", "#!/cart")).toBe("/cart");
    expect(normalizeScreen("/", "#reviews")).toBe("/");
    expect(normalizeScreen("/" + "a".repeat(300)).length).toBe(200);
    expect(normalizeScreen(`/auth/callback/${SHORT_JWT}`)).toBe("/auth/callback/:id"); // a token in the path must not reach the screen name either
    expect(normalizeScreen("/s/aB3-dE5_fG7hJ9kL1mN3pQ")).toBe("/s/:id");
    expect(normalizeScreen("/users/jane%40example.com")).toBe("/users/:id");
    expect(normalizeScreen("/reset-password")).toBe("/reset-password");
    expect(normalizeScreen("/app/", "#/reset/9f2c1a7be44d0a1c3f5e?token=x")).toBe("/app/reset/:id");
  });

  it("describes the browser, viewport and OS from the user agent", () => {
    expect(describe(UA.macChrome, { w: 1440, h: 900, dpr: 2 })).toEqual({ device: "Chrome 130 · 1440x900 @2x", os: "macOS" });
    expect(describe(UA.macSafari, { w: 1280, h: 720, dpr: 1 })).toEqual({ device: "Safari 18.1 · 1280x720", os: "macOS" });
    expect(describe(UA.macSafari, { w: 1024, h: 1366, dpr: 2, touch: 5 }).os).toBe("iPadOS");
    expect(describe(UA.iphone, { w: 393, h: 852, dpr: 3 })).toEqual({ device: "Safari 18.1 · 393x852 @3x", os: "iOS 18.1" });
    expect(describe(UA.iphoneChrome, { w: 390, h: 844, dpr: 3 }).device).toBe("Chrome 130 · 390x844 @3x");
    expect(describe(UA.android, { w: 412, h: 915, dpr: 2.625 })).toEqual({ device: "Chrome 130 · 412x915 @2.63x", os: "Android 14" });
    expect(describe(UA.zalo, { w: 360, h: 780, dpr: 3 }).device).toBe("Chrome 129 (Zalo in-app) · 360x780 @3x");
    expect(describe(UA.edge, {})).toEqual({ device: "Edge 130", os: "Windows" });
    expect(describe(UA.firefox, {}).device).toBe("Firefox 132");
    expect(describe(UA.coccoc, {}).device).toBe("Coc Coc 130");
    expect(describe("curl/8", {})).toEqual({ device: "Browser", os: null });
  });

  it("builds a meta field that always fits the server limits", () => {
    const m = buildMeta({ kind: "bug", text: "  Nút Thanh toán không bấm được  ", screen: "/checkout", url: "https://shop.vn/checkout", device: "Chrome 130", os: "macOS", locale: "vi-VN", build: " ", app_version: undefined, device_id: "abc" });
    expect(m).toEqual({ kind: "bug", text: "Nút Thanh toán không bấm được", platform: "web", screen: "/checkout", url: "https://shop.vn/checkout", device: "Chrome 130", os: "macOS", locale: "vi-VN", device_id: "abc" });
    const long = buildMeta({ kind: "idea", text: "x".repeat(5000), screen: "s".repeat(500), build: "b".repeat(300) }, 4000);
    expect([long.text.length, long.screen.length, long.build.length]).toEqual([4000, 200, 200]);
  });

  it("maps failed sends to a message", () => {
    expect([errorKey(0, ""), errorKey(429, "rate limit exceeded"), errorKey(401, "invalid project key"), errorKey(403, "origin not allowed"), errorKey(413, "images too large together"), errorKey(413, "text too long"), errorKey(415, "invalid jpeg"), errorKey(400, "text is required"), errorKey(500, "x"), errorKey(400, "invalid kind"), errorKey(403, "identify required"), errorKey(400, "missing field: email")])
      .toEqual(["offline", "rate", "setup", "setup", "tooLarge", "textLong", "badImage", "empty", "server", "server", "identify", "server"]);
    for (const lang of LANGS) expect(STRINGS[lang].sentRef).toContain("#{id}");
    for (const lang of LANGS) for (const k of ["offline", "rate", "setup", "tooLarge", "textLong", "badImage", "empty", "server", "identify", "hostMissing", "required", "email", "phone", "choice", "invalid"]) expect(STRINGS[lang].errors[k as keyof typeof STRINGS.en.errors], `${lang}.${k}`).toBeTruthy();
  });

  // The consent text understated what the panel sends: the page address, the system, the language, the device id and the marks had no word in it.
  it("the consent text names everything that is sent, in every language", () => {
    const sample = buildMeta({ kind: "bug", text: "t", screen: "/a", url: "https://example.com/a", device: "Chrome 130", os: "macOS", locale: "en-US", build: "7", app_version: "1.2", device_id: "a".repeat(32) });
    // Each field of meta that is about the visitor, then what the panel adds to the letter; its words in each language.
    const words: Record<string, Record<string, RegExp[]>> = {
      text: { en: [/note/i], vi: [/ghi chú/i] },
      screen: { en: [/address/], vi: [/địa chỉ/] },
      url: { en: [/address/], vi: [/địa chỉ/] },
      device: { en: [/browser/, /screen size/], vi: [/trình duyệt/, /kích thước màn hình/] },
      os: { en: [/system/], vi: [/hệ điều hành/] },
      locale: { en: [/language/], vi: [/ngôn ngữ/] },
      device_id: { en: [/random device id kept in this browser/], vi: [/mã thiết bị ngẫu nhiên lưu trong trình duyệt này/] },
      screenshot: { en: [/screenshot/], vi: [/ảnh chụp/] },
      images: { en: [/images/], vi: [/ảnh bạn thêm/] },
      marks: { en: [/parts of the page you mark/], vi: [/các phần của trang bạn đánh dấu/] },
      logs: { en: [/errors/], vi: [/lỗi/] },
      trail: { en: [/clicks/], vi: [/thao tác/] },
    };
    const notAboutTheVisitor = ["kind", "platform", "build", "app_version"]; // the visitor picks the kind, the site's owner sets the build and version, the platform is always web
    for (const field of Object.keys(sample)) if (!notAboutTheVisitor.includes(field)) expect(words, `new meta field "${field}": name it in the consent text, then here`).toHaveProperty(field);
    for (const lang of LANGS) {
      for (const [what, byLang] of Object.entries(words)) {
        expect(byLang, `${what}: words for ${lang}`).toHaveProperty(lang);
        for (const w of byLang[lang]) expect(STRINGS[lang].consent, `${lang}: ${what}`).toMatch(w);
      }
    }
  });

  it("keeps every language complete and picks the first one it speaks from data-lang, the page or the browser", () => {
    const keys = (o: object): string[] => Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? keys(v).map((x) => `${k}.${x}`) : [k]));
    for (const lang of LANGS) {
      expect(keys(STRINGS[lang]).sort(), lang).toEqual(keys(STRINGS.en).sort());
      for (const k of keys(STRINGS[lang])) expect(k.split(".").reduce((o: any, x) => o[x], STRINGS[lang]), `${lang}.${k}`).toMatch(/\S/);
      for (const k of ["logs", "steps", "markFull", "removeMark", "hideFull", "hidden"] as const) expect(STRINGS[lang][k], `${lang}.${k}`).toContain("{n}");
      expect(STRINGS[lang].consent, `${lang}.consent`).toContain("{days}"); // the mailbox sets the days, so the text must not say a number
      expect(STRINGS[lang].consent, `${lang}.consent`).not.toMatch(/\b90\b/);
      expect(STRINGS[lang].errors.hostMissing, lang).toContain("{name}");
      for (const k of ["name", "email", "phone", "organization", "role", "userId", "environment", "appVersion", "screen"]) expect(STRINGS[lang].fields[k as keyof typeof STRINGS.en.fields], `${lang}.fields.${k}`).toBeTruthy(); // the label of each built-in field
    }
    expect([pickLang("vi", "en"), pickLang(undefined, "vi-VN"), pickLang("", "", ["vi", "en"]), pickLang(undefined, "en", ["vi"]), pickLang(undefined, undefined, [])]).toEqual(["vi", "vi", "vi", "en", "en"]);
    // A language it does not speak passes to the next one; region tags and underscores match their language.
    expect([pickLang(undefined, "fr", ["vi-VN"]), pickLang("de", "ja", ["ko", "en-GB"]), pickLang(" VI_vn "), pickLang("constructor", "__proto__", ["toString"])]).toEqual(["vi", "en", "vi", "en"]);
  });

  it("frames marks and keeps their numbers on screen", () => {
    expect(boxBetween(120.4, 80, 20, 200.6)).toEqual({ x: 20, y: 80, w: 100, h: 121 });
    const rect = { x: 10, y: 20, w: 100, h: 40 };
    expect(frameOf({ type: "element", rect })).toEqual({ x: 6, y: 16, w: 108, h: 48 });
    expect(frameOf({ type: "area", rect })).toEqual(rect);
    const one = (f: { x: number; y: number; w: number; h: number }) => placeBadges([f], 400, 300)[0];
    expect(one({ x: 100, y: 100, w: 50, h: 50 })).toEqual({ x: 89, y: 89 }); // centred on the top-left corner
    expect(one({ x: -40, y: -10, w: 900, h: 900 })).toEqual({ x: 2, y: 2 }); // a box larger than the screen
    expect(one({ x: 395, y: 298, w: 4, h: 4 })).toEqual({ x: 376, y: 276 }); // the corner off the bottom right
    // Frames that start at about the same corner: the later number moves to its next free corner.
    expect(placeBadges([{ x: 100, y: 100, w: 50, h: 50 }, { x: 104, y: 96, w: 200, h: 30 }], 400, 300)).toEqual([{ x: 89, y: 89 }, { x: 293, y: 85 }]);
    // Same frame twice over: top-right, bottom-left, bottom-right, then along the top edge.
    const same = Array.from({ length: 5 }, () => ({ x: 100, y: 100, w: 100, h: 100 }));
    expect(placeBadges(same, 400, 300)).toEqual([{ x: 89, y: 89 }, { x: 189, y: 89 }, { x: 89, y: 189 }, { x: 189, y: 189 }, { x: 113, y: 89 }]);
    const r = { left: 10, top: 10, right: 210, bottom: 110 };
    expect([holds(r, { x: 10, y: 10, w: 200, h: 100 }), holds(r, { x: 9.5, y: 50, w: 20, h: 20 }), holds(r, { x: 50, y: 50, w: 200, h: 10 })]).toEqual([true, true, false]);
    expect(MAX_MARKS).toBe(9);
  });

  it("covers boxes the tester hides: a limit apart from the marks, and where a box meets a frame", () => {
    expect(MAX_HIDES).toBe(20);
    const box = { x: 10, y: 10, w: 100, h: 50 };
    expect([overlaps(box, { x: 100, y: 50, w: 40, h: 40 }), overlaps({ x: 100, y: 50, w: 40, h: 40 }, box), overlaps(box, { x: 20, y: 20, w: 5, h: 5 }), overlaps({ x: 0, y: 0, w: 500, h: 500 }, box)]).toEqual([true, true, true, true]);
    // Touching edges and corners share no area.
    expect([overlaps(box, { x: 110, y: 10, w: 20, h: 50 }), overlaps(box, { x: 10, y: 60, w: 100, h: 20 }), overlaps(box, { x: 110, y: 60, w: 5, h: 5 }), overlaps(box, { x: 200, y: 200, w: 5, h: 5 })]).toEqual([false, false, false, false]);
  });

  it("sums up an element's computed style in one line: font, color, then only what is drawn", () => {
    const four = (k: string, v: string[], tail = "") => Object.fromEntries(["top", "right", "bottom", "left"].map((s, i) => [`${k}-${s}${tail}`, v[i]]));
    const zero = ["0px", "0px", "0px", "0px"];
    const none = ["none", "none", "none", "none"];
    const base = { "font-weight": "600", "font-size": "16px", "line-height": "24px", "font-family": '"Inter", system-ui, sans-serif', color: "rgb(255, 255, 255)", "background-color": "rgba(0, 0, 0, 0)",
      display: "block", opacity: "1", ...four("padding", zero), ...four("margin", zero), ...four("border", zero, "-width"), ...four("border", none, "-style"), ...four("border", ["rgb(0, 0, 0)", "rgb(0, 0, 0)", "rgb(0, 0, 0)", "rgb(0, 0, 0)"], "-color"),
      "border-top-left-radius": "0px", "border-top-right-radius": "0px", "border-bottom-right-radius": "0px", "border-bottom-left-radius": "0px" } as Record<string, string>;
    const sum = (over: Record<string, string> = {}) => styleSummary((p) => ({ ...base, ...over })[p] ?? "");
    const sides = (k: string, v: string[]) => sum(four(k, v));

    expect(sum()).toBe("font: 600 16px/24px Inter; color: rgb(255, 255, 255); display: block"); // nothing zero, transparent or undrawn
    const radius = (v: string[]) => Object.fromEntries(["top-left", "top-right", "bottom-right", "bottom-left"].map((c, i) => [`border-${c}-radius`, v[i]]));
    expect(sum({ "background-color": "rgb(196, 98, 22)", ...four("padding", ["10px", "10px", "10px", "10px"]), ...radius(["8px", "8px", "8px", "8px"]) }))
      .toBe("font: 600 16px/24px Inter; color: rgb(255, 255, 255); background: rgb(196, 98, 22); padding: 10px; border-radius: 8px; display: block");
    expect(sum({ "background-color": "rgb(1, 2, 3)", ...four("padding", ["8px", "16px", "8px", "16px"]), ...four("margin", ["1px", "2px", "3px", "4px"]), ...four("border", ["1px", "1px", "1px", "1px"], "-width"), ...four("border", ["solid", "solid", "solid", "solid"], "-style"),
      ...radius(["4px", "8px", "4px", "8px"]), display: "flex", opacity: "0.5" }))
      .toBe("font: 600 16px/24px Inter; color: rgb(255, 255, 255); background: rgb(1, 2, 3); padding: 8px 16px; margin: 1px 2px 3px 4px; border: 1px solid rgb(0, 0, 0); border-radius: 4px 8px; display: flex; opacity: 0.5");

    // A background counts unless it is fully transparent in any syntax.
    for (const c of ["transparent", "rgba(0, 0, 0, 0)", "rgb(0 0 0 / 0)", "color(srgb 1 1 1 / 0)"]) expect(sum({ "background-color": c }), c).not.toContain("background");
    for (const c of ["rgba(0, 0, 0, 0.5)", "rgb(0 0 0 / 0.5)", "rgb(0, 0, 0)"]) expect(sum({ "background-color": c }), c).toContain(`background: ${c}`);

    // 1, 2, 3 or 4 values, whichever says the same in the fewest.
    expect([sides("padding", ["4px", "4px", "4px", "4px"]), sides("padding", ["4px", "8px", "4px", "8px"]), sides("padding", ["4px", "8px", "2px", "8px"]), sides("padding", ["4px", "8px", "2px", "6px"])].map((v) => /padding: ([^;]*)/.exec(v)![1]))
      .toEqual(["4px", "4px 8px", "4px 8px 2px", "4px 8px 2px 6px"]);
    expect([sides("margin", ["4px", "4px", "2px", "4px"]), sides("margin", ["4px", "8px", "4px", "6px"]), sides("margin", ["0px", "0px", "0px", "5px"])].map((v) => /margin: ([^;]*)/.exec(v)![1])).toEqual(["4px 4px 2px", "4px 8px 4px 6px", "0px 0px 0px 5px"]);
    expect(sum(radius(["50%", "50%", "50%", "50%"]))).toContain("border-radius: 50%;");
    expect(sum(radius(["0px", "4px", "0px", "4px"]))).toContain("border-radius: 0px 4px;");

    // Borders: one line when the four sides agree, else each side that is drawn; none when nothing is.
    const border = (width: string[], style: string[], color = ["red", "red", "red", "red"]) => ({ ...four("border", width, "-width"), ...four("border", style, "-style"), ...four("border", color, "-color") });
    expect(sum(border(["2px", "2px", "2px", "2px"], ["dashed", "dashed", "dashed", "dashed"]))).toContain("; border: 2px dashed red; display");
    expect(sum(border(["1px", "0px", "3px", "0px"], ["solid", "none", "double", "none"], ["red", "red", "blue", "red"]))).toContain("; border-top: 1px solid red; border-bottom: 3px double blue; display");
    expect(sum(border(["1px", "1px", "1px", "1px"], ["solid", "solid", "solid", "solid"], ["red", "red", "red", "blue"]))).toContain("; border-top: 1px solid red; border-right: 1px solid red; border-bottom: 1px solid red; border-left: 1px solid blue; display");
    expect(sum(border(["0px", "0px", "0px", "0px"], ["solid", "solid", "solid", "solid"]))).not.toContain("border");
    expect(sum(border(["3px", "3px", "3px", "3px"], ["none", "none", "none", "none"]))).not.toContain("border");
    expect(sum(border(["3px", "0px", "0px", "0px"], ["solid", "none", "none", "none"]))).toContain("; border-top: 3px solid red; display");

    // Opacity only below 1; the first font family without its quotes; at most 500 characters.
    expect([sum({ opacity: "1" }), sum({ opacity: "0.99" }), sum({ opacity: "0" })].map((v) => v.includes("opacity") ? v.slice(v.indexOf("opacity")) : "")).toEqual(["", "opacity: 0.99", "opacity: 0"]);
    expect(sum({ "font-family": "'Helvetica Neue', Arial" })).toMatch(/^font: 600 16px\/24px Helvetica Neue;/);
    expect(sum({ "font-family": "ui-monospace" })).toMatch(/^font: 600 16px\/24px ui-monospace;/);
    const long = sum({ "font-family": "F".repeat(700) });
    expect(long).toHaveLength(500);
    expect(long.startsWith("font: 600 16px/24px FFFF")).toBe(true);
  });

  it("follows the server limits, slots and send timeout like the React Native kit", () => {
    expect(readLimits({ max_attachments: 6, max_text: 0, max_image_bytes: "9" })).toEqual({ ...DEFAULT_LIMITS, max_attachments: 6 });
    expect(readLimits(null)).toEqual(DEFAULT_LIMITS);
    expect([slotsLeft(4, true, 0), slotsLeft(4, false, 0), slotsLeft(4, true, 3), slotsLeft(4, true, 5)]).toEqual([3, 4, 0, 0]);
    expect([sendTimeout(0), sendTimeout(1), sendTimeout(3 * 1024 * 1024), sendTimeout(100 * 1024 * 1024)]).toEqual([20_000, 30_000, 50_000, 90_000]);
    expect([resizeDims(3200, 1800), resizeDims(800, 600), resizeDims(1000, 4000, 320)]).toEqual([{ w: 1600, h: 900 }, { w: 800, h: 600 }, { w: 80, h: 320 }]);
  });

  it("sends a thumb only when it fits max_thumb_bytes of the server, 64 KB when the server does not say", () => {
    const thumb = (size: number) => ({ size });
    const server = readLimits({ max_thumb_bytes: 20_000 });
    expect([thumbFits(thumb(20_000), server), thumbFits(thumb(20_001), server), thumbFits(thumb(40_000), server)]).toEqual([true, false, false]);
    expect(readLimits({ max_thumb_bytes: 0 }).max_thumb_bytes).toBe(65_536);
    const old = readLimits({ max_attachments: 4 }); // a server from before max_thumb_bytes
    expect([thumbFits(thumb(65_536), old), thumbFits(thumb(65_537), old), thumbFits(null, old)]).toEqual([true, false, false]);
  });

  it("records page errors as short lines, newest 20, with seconds before sending", () => {
    expect(errText(new TypeError("cart is undefined"))).toBe("TypeError: cart is undefined");
    expect(errText({ code: 7 })).toBe('{"code":7}');
    expect(errText("x".repeat(400))).toHaveLength(300);
    const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
    expect(errText(cyclic)).toBe("[object Object]");
    const list: { at: number; n: number }[] = [];
    for (let n = 0; n < 25; n++) pushLog(list, { at: 1000 + n * 1000, n });
    expect(list.map((e) => e.n)).toEqual(Array.from({ length: 20 }, (_, n) => n + 5));
    expect(logsForSend([{ at: 1000, kind: "error", message: "m" }], 13_600)).toEqual([{ kind: "error", message: "m", seconds_before: 13 }]);
  });

  it("builds the shortest unique selector from tags, :nth-of-type and hand-written ids", () => {
    type N = { tagName: string; id?: string; parentElement: N | null; children: N[] };
    const node = (tagName: string, parent: N | null, id = ""): N => { const n: N = { tagName, id, parentElement: parent, children: [] }; parent?.children.push(n); return n; };
    const html = node("HTML", null), body = node("BODY", html), main = node("MAIN", body, "app");
    const sec1 = node("SECTION", main), sec2 = node("SECTION", main);
    node("BUTTON", sec1); const pay = node("BUTTON", sec2); const pay2 = node("BUTTON", sec2);
    const gen = node("DIV", body, ":r1:"), inGen = node("SPAN", gen);
    const counts: Record<string, number> = { button: 3, "button:nth-of-type(1)": 2, "section:nth-of-type(2) > button:nth-of-type(1)": 1, "button:nth-of-type(2)": 1, span: 1 };
    const count = (s: string) => counts[s] ?? 0;
    expect(cssPath(pay, count)).toBe("section:nth-of-type(2) > button:nth-of-type(1)");
    expect(cssPath(pay2, count)).toBe("button:nth-of-type(2)");
    expect(cssPath(inGen, count)).toBe("span");
    expect(cssPath(pay, () => 2)).toBe("body > #app > section:nth-of-type(2) > button:nth-of-type(1)"); // never unique: the whole path
    expect(cssPath(inGen, () => 2)).toBe("body > div > span"); // a generated id (:r1:) is not used
  });

  it("describes the element with safe attributes only, never a value", () => {
    expect(openingTag("BUTTON", [["class", "btn  primary"], ["value", "4111 1111"], ["type", "submit"], ["onclick", "pay()"], ["data-testid", "pay"], ["aria-label", 'say "hi"']]))
      .toBe('<button class="btn primary" type="submit" data-testid="pay">');
    expect(openingTag("INPUT", [["name", "email"], ["value", "a@b.c"], ["type", "email"]])).toBe('<input name="email" type="email">');
    // Free text can hold a name or an address: aria-label, title, alt, placeholder and value are never sent; a long data-* value is not a test id.
    expect(openingTag("A", [["href", "https://a.test/u/42"], ["aria-label", "Account of Jane Doe jane@example.com"], ["title", "Sign out jane@example.com"], ["alt", "Jane"], ["placeholder", "Your email"], ["value", "x"], ["data-testid", "user-menu"]]))
      .toBe('<a href="https://a.test/u/42" data-testid="user-menu">');
    expect(openingTag("DIV", [["data-testid", "x".repeat(40)]])).toBe(`<div data-testid="${"x".repeat(40)}">`);
    expect(openingTag("DIV", [["data-testid", "x".repeat(41)], ["class", "card"]])).toBe('<div class="card">');
    expect(openingTag("DIV", [["data-testid", `${"x".repeat(40)} `]])).toBe(`<div data-testid="${"x".repeat(40)}">`); // the value is trimmed first
    // Not in the list: nothing else goes along, however short.
    expect(openingTag("DIV", [["data-user", "jane"], ["data-token", "abc"], ["onclick", "x()"]])).toBe("<div>");
    expect(shortName("BUTTON", "", ["btn", "primary", "big"])).toBe("button.btn.primary");
    expect(shortName("DIV", "cart", ["x"])).toBe("#cart");
    expect(shortName("DIV", ":r2:", ["hover:bg-red", "card"])).toBe("div.card");
  });

  it("reads no text from a form field, an editable element or an element that holds one", () => {
    const el = (tagName: string, extra: Record<string, unknown> = {}) => ({ tagName, isContentEditable: false, querySelector: () => null, ...extra });
    for (const t of ["INPUT", "TEXTAREA", "SELECT"]) expect(holdsInput(el(t)), t).toBe(true);
    expect(holdsInput(el("DIV", { isContentEditable: true }))).toBe(true); // contenteditable on it or an ancestor, "" and "plaintext-only" included
    expect(holdsInput(el("DIV", { querySelector: (sel: string) => (sel.startsWith("[contenteditable]") ? {} : null) }))).toBe(true); // a wrapper around an editor
    expect(holdsInput(el("BUTTON"))).toBe(false);
    expect(holdsInput(el("svg", { isContentEditable: undefined }))).toBe(false);
    let asked = "";
    holdsInput(el("DIV", { querySelector: (sel: string) => { asked = sel; return null; } }));
    expect(asked).toBe('[contenteditable]:not([contenteditable="false" i])'); // contenteditable="false" does not count
  });

  it("names a form field by its hand-written id, else its name attribute, else its tag and classes; keeps the last 10 steps", () => {
    expect(fieldName("INPUT", "email", ["x"], "user_email")).toBe("#email");
    expect(fieldName("INPUT", ":r3:", ["field"], "user_email")).toBe('input[name="user_email"]');
    expect(fieldName("SELECT", "", [], "size")).toBe('select[name="size"]');
    expect(fieldName("TEXTAREA", "", [], 'a"b\\c')).toBe('textarea[name="abc"]'); // quotes and backslashes cannot break out of the name
    expect(fieldName("INPUT", "", [], "n".repeat(80))).toBe(`input[name="${"n".repeat(60)}"]`);
    expect(fieldName("INPUT", ":r3:", ["field", "wide", "big"], "")).toBe("input.field.wide");
    expect(fieldName("INPUT", "", [])).toBe("input");
    expect(fieldName("INPUT", "", [], '"\\')).toBe("input");
    expect(TRAIL_MAX).toBe(10);
    const trail: { at: number; n: number }[] = [];
    for (let n = 0; n < 14; n++) pushLog(trail, { at: 1000 + n * 1000, n }, TRAIL_MAX);
    expect(trail.map((e) => e.n)).toEqual(Array.from({ length: 10 }, (_, n) => n + 4));
  });
});

group("widget photo picks", () => {
  // prepare() that ends when the test says so, so that picks overlap the way two quick taps on "Add image" do.
  const lab = () => {
    const waiting = new Map<string, () => void>();
    const prepare = (f: string) => new Promise<string>((ok, fail) => waiting.set(f, () => (f.startsWith("bad") ? fail(new Error("decode")) : ok("ok:" + f))));
    const finish = async (...names: string[]) => { for (const n of names) { waiting.get(n)!(); await new Promise((r) => setTimeout(r, 0)); } }; // one at a time: the next prepare() starts after the last one ends
    return { prepare, finish };
  };

  // Two quick picks of 3 gave 6 thumbnails with a limit of 4: the second pick counted only the images that were finished.
  it("never holds more than the capacity when a second pick starts while the first is still being prepared", async () => {
    const { prepare, finish } = lab();
    let most = 0;
    const set = makePhotos(() => { most = Math.max(most, set.items.length + set.busy); });
    const first = set.add(["a1", "a2", "a3"], 4, prepare);
    expect([first.dropped, set.busy]).toEqual([0, 3]); // the places are taken before the first image is decoded
    const second = set.add(["b1", "b2", "b3"], 4, prepare);
    expect([second.dropped, set.busy]).toEqual([2, 4]); // only one more fits
    await finish("a1", "a2", "a3", "b1");
    expect([await first.done, await second.done]).toEqual([false, false]);
    expect(set.items).toEqual(["ok:a1", "ok:a2", "ok:a3", "ok:b1"]);
    expect([set.busy, most]).toEqual([0, 4]);
    const third = set.add(["c1"], 4, prepare); // full now: nothing is taken, nothing waits
    expect([third.dropped, set.items.length, set.busy]).toEqual([1, 4, 0]);
  });

  it("is busy until the last pick is done, not until the first one ends", async () => {
    const { prepare, finish } = lab();
    const set = makePhotos();
    const first = set.add(["a1"], 6, prepare);
    const second = set.add(["b1", "b2"], 6, prepare);
    expect(set.busy).toBe(3);
    await finish("a1");
    await first.done;
    expect(set.busy).toBe(2); // a flag that the first pick cleared would say "done" here
    await finish("b1", "b2");
    await second.done;
    expect([set.busy, set.items.length]).toEqual([0, 3]);
  });

  it("idle() waits for every pick, so Send never goes without an image that is still being prepared", async () => {
    const { prepare, finish } = lab();
    const set = makePhotos();
    await set.idle(); // nothing to wait for
    set.add(["a1"], 6, prepare);
    set.add(["b1", "b2"], 6, prepare);
    let idle = false;
    const waiting = set.idle().then(() => { idle = true; });
    await finish("a1", "b1");
    expect(idle).toBe(false);
    await finish("b2");
    await waiting;
    expect([idle, set.busy, set.items]).toEqual([true, 0, ["ok:a1", "ok:b1", "ok:b2"]]);
  });

  it("frees the place of an image that cannot be prepared, and says so", async () => {
    const { prepare, finish } = lab();
    const set = makePhotos();
    const pick = set.add(["bad1", "a1"], 2, prepare);
    await finish("bad1", "a1");
    expect(await pick.done).toBe(true);
    expect([set.busy, set.items]).toEqual([0, ["ok:a1"]]);
    const again = set.add(["a2"], 2, prepare); // the failed image did not use up the room
    await finish("a2");
    expect([again.dropped, await again.done, set.items]).toEqual([0, false, ["ok:a1", "ok:a2"]]);
  });

  it("keeps an image that finishes after the visitor removed another one", async () => {
    const { prepare, finish } = lab();
    const set = makePhotos();
    const pick = set.add(["a1", "a2"], 4, prepare);
    await finish("a1");
    set.items.splice(0, 1); // the panel removes a tile in place
    await finish("a2");
    await pick.done;
    expect(set.items).toEqual(["ok:a2"]);
  });
});

group("panel CSS", () => {
  it("keeps form fields at 16px on touch screens, so iOS does not zoom the page on focus", async () => {
    const { readFile } = await import("node:fs/promises");
    const css = await readFile(new URL("../public/widget/app.js", import.meta.url), "utf8");
    expect(css).toMatch(/@media \(pointer: coarse\) \{ textarea, input, select \{ font-size: 16px; \} \}/);
  });
});


// The panel is DOM code that no test here runs, so this reads its source, like the CSS check above; the behavior was tried in a browser.
group("empty note error", () => {
  it("shows 'write a few words first' right under the note, which points at it and turns invalid", async () => {
    const { readFile } = await import("node:fs/promises");
    const src = await readFile(new URL("../public/widget/app.js", import.meta.url), "utf8");
    const form = src.slice(src.indexOf("function form("), src.indexOf("// ---------- mark the problem"));
    const id = /ui\.text = h\("textarea", \{[^}]*"aria-describedby": "([\w-]+)"/.exec(form)?.[1]; // the note describes itself with the line that follows it
    expect(id, "the textarea needs aria-describedby").toBeTruthy();
    expect(form).toMatch(new RegExp(`ui\\.noteErr = h\\("p", \\{[^}]*id: "${id}"`));
    expect(form).toMatch(/ui\.text, ui\.noteErr,/);
    expect(src).toMatch(/function setNoteError\(msg\) \{[^]*?setAttribute\("aria-invalid", "true"\)[^]*?removeAttribute\("aria-invalid"\)/);
    expect(src).toMatch(/textarea\[aria-invalid="true"\]/); // red while it shows
    expect(form).toMatch(/oninput: \(\) => \{[^}]*setNoteError\(""\)/); // gone as soon as the visitor types
    // An empty note goes to that line, not to the shared one above Send.
    const send = src.slice(src.indexOf("async function send()"));
    expect(send).toMatch(/if \(!text\) \{[^}]*setNoteError\(t\.errors\.empty\)/);
    expect(send).not.toMatch(/setError\(t\.errors\.empty\)/);
  });
});

// The privacy and diagnostics settings of a mailbox, as the widget applies them (docs/settings.md).
group("mask selectors", () => {
  const BAD = "!!not a selector"; // the fakes below throw on it, as querySelector does on a selector it cannot parse
  const check = (sel: string) => { if (sel === BAD) throw new SyntaxError("not a valid selector"); };
  const el = (matches: string[], holds: string[] = []) => ({
    matches: (sel: string) => { check(sel); return matches.includes(sel); },
    querySelector: (sel: string) => { check(sel); return holds.includes(sel) ? {} : null; },
  });

  it("always has the password, card and data-postbox-mask selectors, first, whatever the mailbox sends", () => {
    expect(FIXED_MASK).toEqual(['input[type="password"]', '[autocomplete^="cc-"]', "[data-postbox-mask]"]);
    expect(maskList()).toEqual(FIXED_MASK);
    for (const none of [undefined, null, [], "a", 7, {}]) expect(maskList(none), String(none)).toEqual(FIXED_MASK);
    expect(maskList([".price", "#card"])).toEqual([...FIXED_MASK, ".price", "#card"]);
    expect(maskList([".a", 7, null, "", "  ", ".b"])).toEqual([...FIXED_MASK, ".a", ".b"]); // only text counts
    expect(maskList([".price"]).slice(0, 3)).toEqual(FIXED_MASK);
  });

  it("matches an element against the fixed list and the mailbox's selectors", () => {
    const list = maskList([".price", "#card-number"]);
    for (const hit of ['input[type="password"]', '[autocomplete^="cc-"]', "[data-postbox-mask]", ".price", "#card-number"]) expect(matchesMask(el([hit]), list), hit).toBe(true);
    expect(matchesMask(el([".total"]), list)).toBe(false);
    expect(matchesMask(el([".price"]), maskList())).toBe(false); // an extra selector the mailbox does not have covers nothing
    expect(matchesMask(el(["[data-postbox-mask]"]), maskList())).toBe(true);
  });

  it("skips a selector the browser cannot parse, and the others still apply", () => {
    const list = maskList([BAD, ".price"]);
    expect(matchesMask(el([".price"]), list)).toBe(true);
    expect(matchesMask(el(["[data-postbox-mask]"]), list)).toBe(true); // the fixed list is before it
    expect(matchesMask(el([".total"]), list)).toBe(false); // no throw
    expect(holdsMask(el([], [".price"]), list)).toBe(true);
    expect(holdsMask(el([], []), list)).toBe(false);
    expect(holdsMask(el([], ["[data-postbox-mask]"]), maskList([BAD]))).toBe(true);
    const page = { querySelectorAll: (sel: string) => { check(sel); return ({ ".price": ["p1", "p2"], "[data-postbox-mask]": ["m1"], "#x": ["p2"] } as Record<string, string[]>)[sel] ?? []; } };
    expect(maskedElements(page, maskList([BAD, ".price", "#x"]))).toEqual(["m1", "p1", "p2"]); // each element once
    expect(maskedElements(page, maskList([BAD]))).toEqual(["m1"]);
  });

  it("the widget reads the mask through these helpers only, so no code path can use the mailbox's list without the fixed one", async () => {
    const { readFile } = await import("node:fs/promises");
    const src = await readFile(new URL("../public/widget/app.js", import.meta.url), "utf8");
    expect(src).not.toMatch(/\bMASK\b/);
    expect(src).toContain("masks = maskList(j.privacy?.maskSelectors)");
    expect(src).toContain("maskedElements(document, masks)"); // the screenshot
    expect(src).toContain("matchesMask(n, masks)"); // the text of marks and steps
    expect(src).toMatch(/let masks = maskList\(\);/); // starts with the fixed list only
    expect(src).toMatch(/!policyKnown \|\| holdsInput/); // no text of an element before the settings are known
    expect(src).toContain("the mailbox settings could not be read"); // no screenshot when they cannot be read
    // the notice is text, never markup
    expect(src).not.toMatch(/\.innerHTML\s*=|insertAdjacentHTML\(/);
    expect(src).toMatch(/h\("p", \{ class: "notice" \}, notice\)/);
  });
});

group("diagnostics in the widget", () => {
  const e = (kind: string, n: number) => ({ kind, message: `${kind}${n}`, at: n });
  const caps = (c: [boolean, number], n: [boolean, number]) => ({ console: { enabled: c[0], max: c[1] }, network: { enabled: n[0], max: n[1] } });

  it("reads the mailbox settings over the defaults: on, 20 of each", () => {
    expect(readDiagnostics(undefined)).toEqual(caps([true, 20], [true, 20]));
    expect(readDiagnostics({ console: { enabled: false, max: 5 }, network: { max: 50 } })).toEqual(caps([false, 5], [true, 50]));
    expect(readDiagnostics({ console: { enabled: "no", max: 51 }, network: { enabled: true, max: -1 } })).toEqual(caps([true, 20], [true, 20])); // a bad value keeps the default
    expect(readDiagnostics({ console: { max: 0 } }).console).toEqual({ enabled: true, max: 0 });
    expect(LOG_CEILING).toEqual(caps([true, 50], [true, 50])); // before the settings arrive
  });

  it("keeps the newest `max` of each group in order, and a group that is off holds nothing", () => {
    const list = [e("error", 1), e("request", 2), e("console", 3), e("resource", 4), e("request", 5), e("rejection", 6), e("request", 7)];
    expect(trimLogs([...list], caps([true, 2], [true, 2])).map((x: { at: number }) => x.at)).toEqual([3, 5, 6, 7]); // console: 3 and 6; network: 5 and 7
    expect(trimLogs([...list], caps([true, 50], [true, 1])).map((x: { at: number }) => x.at)).toEqual([1, 3, 6, 7]);
    expect(trimLogs([...list], caps([false, 50], [true, 50])).map((x: { kind: string }) => x.kind)).toEqual(["request", "resource", "request", "request"]);
    expect(trimLogs([...list], caps([true, 50], [false, 50])).map((x: { kind: string }) => x.kind)).toEqual(["error", "console", "rejection"]);
    expect(trimLogs([...list], caps([false, 20], [false, 20]))).toEqual([]);
    expect(trimLogs([...list], caps([true, 0], [true, 0]))).toEqual([]);
    expect(trimLogs([{ kind: "unknown", message: "x", at: 1 }], caps([true, 5], [true, 5]))).toEqual([]);
    const same = [...list];
    expect(trimLogs(same, LOG_CEILING)).toBe(same); // in place
    expect(same).toHaveLength(7);
  });

  it("says whether a kind is recorded", () => {
    expect([logEnabled("error", caps([true, 5], [false, 5])), logEnabled("request", caps([true, 5], [false, 5])), logEnabled("resource", caps([true, 5], [true, 5]))]).toEqual([true, false, true]);
    expect(logEnabled("console", caps([true, 0], [true, 5]))).toBe(false); // max 0 records nothing
    expect(logEnabled("nope", LOG_CEILING)).toBe(false);
  });

  it("keeps the id of a request from the first header the page may read, and nothing odd", () => {
    const headers = (h: Record<string, string>) => (name: string) => h[name] ?? null;
    expect(requestId(headers({ "x-request-id": "req_8f2a91" }))).toBe("req_8f2a91");
    expect(requestId(headers({ "cf-ray": "8a1b2c3d4e5f6789-SIN", "x-vercel-id": "sin1::abc" }))).toBe("8a1b2c3d4e5f6789-SIN");
    expect(requestId(headers({ "x-vercel-id": "sin1::iad1::abcde-1700000000000-0123456789ab" }))).toBe("sin1::iad1::abcde-1700000000000-0123456789ab");
    expect(requestId(headers({ "x-request-id": "bad id;<b>", "cf-ray": "8a1b-SIN" }))).toBe("8a1b-SIN"); // an odd value is passed over
    expect(requestId(headers({ "x-request-id": "x".repeat(101) }))).toBeUndefined();
    expect(requestId(headers({}))).toBeUndefined(); // a header the page may not read answers null
  });

  it("builds a request entry with the method, address, status, duration and id, and nothing else", () => {
    expect(requestEntry("POST", "https://api.example.com/cart", 502, "Bad Gateway", 1234.6, "req_1")).toEqual({
      kind: "request", method: "POST", url: "https://api.example.com/cart", status: 502, message: "Bad Gateway", duration_ms: 1235, request_id: "req_1",
    });
    const noAnswer = requestEntry("GET", "https://api.example.com/x", 0, "timeout", -3);
    expect(noAnswer).toEqual({ kind: "request", method: "GET", url: "https://api.example.com/x", status: 0, message: "timeout", duration_ms: 0 });
    expect(noAnswer).not.toHaveProperty("request_id");
    expect(Object.keys(requestEntry("GET", "u", 500, "", 1, "id")).sort()).toEqual(["duration_ms", "kind", "message", "method", "request_id", "status", "url"]); // never a body, header or cookie
  });

  it("redacts the secret values of a request address through cleanUrl, whatever the name", () => {
    const query = ["token", "key", "secret", "password", "auth", "code", "session", "sig"].map((k) => `${k}=v1`).join("&");
    expect(cleanUrl(`https://api.example.com/v1/items?page=2&${query}`)).toBe(`https://api.example.com/v1/items?page=2&${["token", "key", "secret", "password", "auth", "code", "session", "sig"].map((k) => `${k}=redacted`).join("&")}`);
    expect(cleanUrl("https://api.example.com/v1/items?cursor=Kf93LmQp0Zx7TnV2aB8c&q=ao")).toBe("https://api.example.com/v1/items?cursor=redacted&q=ao"); // a long random value
    expect(cleanUrl("https://u:p@example.com/v1/items/9f2c1a7be44d0a1c3f5e")).toBe("https://example.com/v1/items/:id"); // credentials and a secret path segment
  });

  it("cuts a long string to what the server keeps, so 100 entries stay far under the meta limit", () => {
    const long = fitLog({ kind: "error", message: "m".repeat(900), source: "s".repeat(900), url: "u".repeat(2000), method: "GET" });
    expect([long.message.length, long.source.length, long.url.length, long.method]).toEqual([300, 300, 500, "GET"]);
    expect(fitLog({ kind: "request", message: "" })).toEqual({ kind: "request", message: "" });
    expect(fitLog({ kind: "console" })).toEqual({ kind: "console", message: "" });
  });
});

group("widget form", () => {
  const f = (key: string, extra: object = {}) => ({ key, label: null, type: "text", mode: "optional", source: "ask", ...extra }) as any;

  it("reads GET /api/config and leaves out anything that does not pass the checks", () => {
    expect(readConfig(null)).toEqual(NO_CONFIG);
    expect(readConfig("nope")).toEqual(NO_CONFIG);
    expect(readConfig({ form: { fields: "x" }, widget: 5, access: [] })).toEqual(NO_CONFIG);
    const c = readConfig({
      form: { fields: [
        { key: "email", label: null, type: "email", mode: "required", source: "auto-or-ask" },
        { key: "plan", label: " Plan ", type: "select", choices: ["free", "", 3, "pro"], mode: "optional", source: "ask" },
        { key: "bad type", type: "text", mode: "optional", source: "ask" }, { key: "x", type: "color", mode: "optional", source: "ask" }, { key: "y", type: "text", mode: "maybe", source: "ask" },
        { key: "z", type: "text", mode: "optional", source: "sometimes" }, { key: "empty", type: "select", choices: [], mode: "optional", source: "ask" }, { key: 7 }, null, "text",
      ] },
      widget: { launcher: { position: "top-left", label: "  Help  ", background: "#1A2B3C", text: "red", hidden: true }, strings: { send: "Go", "errors.empty": "", bad: 5 } },
      access: { allowAnonymous: false },
    });
    expect(c.fields).toEqual([
      { key: "email", label: null, type: "email", mode: "required", source: "auto-or-ask" },
      { key: "plan", label: "Plan", type: "select", mode: "optional", source: "ask", choices: ["free", "pro"] },
    ]);
    expect(c.launcher).toEqual({ position: "top-left", label: "Help", background: "#1A2B3C", text: null, hidden: true });
    expect(c.strings).toEqual({ send: "Go" });
    expect(c.allowAnonymous).toBe(false);
    expect(readConfig({ widget: { launcher: { position: "middle", label: "x".repeat(60) } } }).launcher).toMatchObject({ position: null, label: "x".repeat(40), hidden: false });
    expect(readConfig({ form: { fields: Array.from({ length: 30 }, (_, i) => f(`k${i}`)) } }).fields).toHaveLength(19);
  });

  it("overrides the widget's texts by key and ignores a key that names no text", () => {
    const base = STRINGS.en;
    const t = withStrings(base, { send: "Submit", "errors.empty": "Type something.", "kinds.bug": "Defect", "fields.email": "E-mail", nope: "x", "errors.nope": "x", "kinds": "x", "kinds.bug.deep": "x", "": "x", send2: "" });
    expect([t.send, t.errors.empty, t.kinds.bug, t.fields.email]).toEqual(["Submit", "Type something.", "Defect", "E-mail"]);
    expect(t.kinds).toEqual({ ...base.kinds, bug: "Defect" });
    expect(t).not.toHaveProperty("nope");
    expect(base.send).toBe("Send"); // the base is not changed
    expect(withStrings(base, { "__proto__.polluted": "x", "constructor.name": "x", "constructor.prototype.x": "y" })).toEqual(base);
    expect(({} as any).polluted).toBeUndefined();
    expect(withStrings(base, undefined)).toEqual(base);
    for (const lang of LANGS) expect(withStrings(STRINGS[lang], { send: "Go" }).send, lang).toBe("Go");
  });

  it("names a field by its own label, else the widget's text for a built-in field, else its key", () => {
    expect([fieldLabel(STRINGS.en, f("email")), fieldLabel(STRINGS.vi, f("phone")), fieldLabel(STRINGS.en, f("plan", { label: "Plan" })), fieldLabel(STRINGS.en, f("plan")), fieldLabel(STRINGS.en, f("constructor"))])
      .toEqual(["Email", "Số điện thoại", "Plan", "plan", "constructor"]);
  });

  it("reads identify(): id becomes userId, text and numbers only, empty values dropped", () => {
    expect(cleanIdentity({ id: 42, name: "  Tester ", email: "tester@example.com", phone: "", organization: null, role: { admin: true }, extra: "x", plan: "pro" })).toEqual({ userId: "42", name: "Tester", email: "tester@example.com" });
    expect(cleanIdentity({ id: NaN, name: Infinity })).toEqual({});
    for (const bad of [undefined, null, "Tester", 5, true]) expect(cleanIdentity(bad), String(bad)).toEqual({});
  });

  it("reads setContext(): environment, appVersion, screen and custom keys; who the reporter is is left to identify()", () => {
    expect(cleanContext({ environment: "staging", appVersion: 12, screen: " Checkout ", plan: "pro", userId: "u", name: "Tester", email: "a@example.com", phone: "1", organization: "o", role: "r", "bad key": "x", Upper: "x", "1x": "x", obj: { a: 1 } }))
      .toEqual({ environment: "staging", appVersion: "12", screen: "Checkout", plan: "pro", obj: "" });
    expect(cleanContext(["a"])).toEqual({});
    expect(cleanContext(null)).toEqual({});
    const long = cleanContext({ __proto__: "x", constructor: "y" } as any);
    expect(Object.getPrototypeOf(long)).toBe(Object.prototype);
  });

  it("merges setContext() calls into the page context, and an empty value removes its key", () => {
    let page = {};
    page = mergeContext(page, cleanContext({ screen: "Cart", plan: "pro" }));
    page = mergeContext(page, cleanContext({ environment: "staging" }));
    expect(page).toEqual({ screen: "Cart", plan: "pro", environment: "staging" });
    page = mergeContext(page, cleanContext({ screen: null, plan: "" }));
    expect(page).toEqual({ environment: "staging" });
    expect(mergeContext({}, cleanContext({ screen: "A" }))).toEqual({ screen: "A" });
  });

  it("cleans a value as the server does: one line, or the lines of a textarea", () => {
    expect([fieldText(f("a"), "  Tester\n## x\u0000 "), fieldText(f("a"), 12), fieldText(f("a"), null), fieldText(f("a"), {}), fieldText(f("a", { type: "textarea" }), " one\r\ntwo\u0000\n ")]).toEqual(["Tester ## x", "12", "", "", "one\ntwo"]);
  });

  it("plans the fields: hidden ones out, auto ones read-only with the page's value, the others asked and filled from it first", () => {
    const form = [f("name", { mode: "hidden" }), f("email", { type: "email", mode: "required", source: "auto-or-ask" }), f("userId", { source: "auto" }), f("phone", { type: "phone", source: "ask" }), f("plan", { type: "select", choices: ["free", "pro"], source: "auto-or-ask" })];
    const host = { name: "Tester", email: "tester@example.com", userId: "u1", phone: "0901 234 567", plan: "pro" };
    expect(planFields(form, host).map((p: any) => [p.key, p.auto, p.value])).toEqual([["email", true, "tester@example.com"], ["userId", true, "u1"], ["phone", false, "0901 234 567"], ["plan", true, "pro"]]);
    // No page value: auto-or-ask is asked, auto is empty (not shown, not sent).
    expect(planFields(form, {}).map((p: any) => [p.key, p.auto, p.value])).toEqual([["email", false, ""], ["userId", true, ""], ["phone", false, ""], ["plan", false, ""]]);
    // What the reporter typed wins over the page's value in an asked field, also when it is empty; never in an auto field.
    expect(planFields(form, host, { phone: "", email: "x@example.com", userId: "u2" }).map((p: any) => [p.key, p.value])).toEqual([["email", "tester@example.com"], ["userId", "u1"], ["phone", ""], ["plan", "pro"]]);
    expect(planFields(form, {}, { email: "me@example.com" }).map((p: any) => p.value)).toEqual(["me@example.com", "", "", ""]);
    expect(planFields([], host)).toEqual([]);
    expect(planFields(form, { constructor: "x", toString: "y" })[0].value).toBe("");
  });

  it("ignores a page value that fails the checks of its field, as if the page had given none", () => {
    const form = [f("email", { type: "email", source: "auto-or-ask" }), f("phone", { type: "phone", source: "auto" }), f("plan", { type: "select", choices: ["free", "pro"], source: "ask" }), f("name", { source: "auto-or-ask" })];
    const plan = planFields(form, { email: "not an email", phone: "call me", plan: "enterprise", name: "x".repeat(201) });
    expect(plan.map((p: any) => [p.key, p.auto, p.value])).toEqual([["email", false, ""], ["phone", true, ""], ["plan", false, ""], ["name", false, ""]]);
    expect(fieldsToSend(plan)).toEqual({});
  });

  it("checks a field like the server: required, email, phone, select, lengths", () => {
    const p = (type: string, value: unknown, extra: object = {}) => fieldProblem(f("k", { type, choices: ["a", "b"], ...extra }), value);
    expect([p("email", "tester@example.com"), p("email", "ana@example"), p("email", `${"a".repeat(64)}@${"b".repeat(185)}.com`), p("email", `${"a".repeat(64)}@${"b".repeat(186)}.com`)]).toEqual(["", "invalid", "", "invalid"]);
    expect([p("phone", "+84 (90) 123-4567"), p("phone", "()"), p("phone", "1".repeat(40)), p("phone", "1".repeat(41)), p("phone", "12a")]).toEqual(["", "invalid", "", "invalid", "invalid"]);
    expect([p("select", "a"), p("select", "c"), p("text", "x".repeat(200)), p("text", "x".repeat(201)), p("textarea", "x".repeat(2000)), p("textarea", "x".repeat(2001))]).toEqual(["", "invalid", "", "invalid", "", "invalid"]);
    expect([p("text", ""), p("text", "   "), p("text", null), p("text", "", { mode: "required" }), p("text", "  ", { mode: "required" }), p("email", "bad", { mode: "required" })]).toEqual(["", "", "", "required", "required", "invalid"]);
  });

  it("agrees with the server on every value, so the panel never lets through what the server refuses, or the reverse", () => {
    const cases: [string, string[]][] = [
      ["email", ["tester@example.com", "a@b.c", "ana@", "@b.c", "a b@c.d", "a@@c.d", "a@b", "x".repeat(255), `${"a".repeat(64)}@${"b".repeat(185)}.com`, `${"a".repeat(64)}@${"b".repeat(186)}.com`, "\u00e9a@example.com", " tester@example.com "]],
      ["phone", ["0901234567", "+84 (90) 123-4567", "()", "+", " ", "1".repeat(40), "1".repeat(41), "12.5", "tel: 123", "1\n2"]],
      ["select", ["a", "b", "c", "A", "a,b", " a "]],
      ["text", ["Tester", "x".repeat(200), "x".repeat(201), "Test\nUser", " "]],
      ["textarea", ["x".repeat(2000), "x".repeat(2001), "a\nb", "\n"]],
    ];
    for (const [type, values] of cases) for (const mode of ["optional", "required"]) for (const v of values) {
      const field = f("k", { type, mode, choices: type === "select" ? ["a", "b"] : undefined });
      const server = checkFields({ k: v }, [field], { anonymous: true });
      expect(fieldProblem(field, v) === "", `${type} ${mode} ${JSON.stringify(v).slice(0, 30)}`).toBe("ok" in server);
    }
  });

  it("lists what blocks a send: a required field that is empty or invalid, and a required auto field that the page did not give", () => {
    const form = [f("email", { type: "email", mode: "required", source: "ask" }), f("userId", { mode: "required", source: "auto" }), f("name", { source: "ask" }), f("phone", { type: "phone", source: "ask" })];
    expect(fieldProblems(planFields(form, {}, { phone: "abc" }))).toEqual([{ key: "email", problem: "required" }, { key: "userId", problem: "host" }, { key: "phone", problem: "invalid" }]);
    expect(fieldProblems(planFields(form, { userId: "u1" }, { email: "tester@example.com" }))).toEqual([]);
  });

  it("sends only the fields that have a value, by key, in the order of the form; nothing for a hidden field", () => {
    const form = [f("phone", { type: "phone" }), f("name", { mode: "hidden" }), f("email", { type: "email", source: "auto-or-ask" }), f("userId", { source: "auto" }), f("plan", { type: "select", choices: ["free"] })];
    const plan = planFields(form, { name: "Tester", email: "tester@example.com", userId: 7 }, { phone: "  0901 234 567 " });
    const sent = fieldsToSend(plan);
    expect(sent).toEqual({ phone: "0901 234 567", email: "tester@example.com", userId: "7" });
    expect(Object.keys(sent)).toEqual(["phone", "email", "userId"]);
    expect(fieldsToSend([])).toEqual({});
    expect(buildMeta({ kind: "bug", text: "t", fields: sent }).fields).toEqual(sent);
    expect(buildMeta({ kind: "bug", text: "t", fields: {} })).not.toHaveProperty("fields");
    expect(buildMeta({ kind: "bug", text: "t" })).not.toHaveProperty("fields");
  });

  it("turns a problem into the text of an error, and reads the server's answers about a field", () => {
    expect([problemKey("text", "required"), problemKey("email", "invalid"), problemKey("phone", "invalid"), problemKey("select", "invalid"), problemKey("text", "invalid"), problemKey("textarea", "invalid")])
      .toEqual(["required", "email", "phone", "choice", "invalid", "invalid"]);
    expect([serverFieldProblem(400, "missing field: email"), serverFieldProblem(400, "invalid field: appVersion"), serverFieldProblem(400, "invalid fields"), serverFieldProblem(403, "missing field: email"), serverFieldProblem(400, undefined), serverFieldProblem(400, "invalid kind")])
      .toEqual([{ key: "email", problem: "required" }, { key: "appVersion", problem: "invalid" }, null, null, null, null]);
  });

  it("asks for an identity only when the mailbox refuses anonymous letters, and only a userId, email or name counts", () => {
    expect([needsIdentity(true, {}), needsIdentity(false, {}), needsIdentity(false, { role: "admin" }), needsIdentity(false, { userId: "1" }), needsIdentity(false, { email: "a@example.com" }), needsIdentity(false, { name: "Tester" })])
      .toEqual([false, true, true, false, false, false]);
  });

  it("takes the server from the endpoint option when it is an http(s) URL, else from where the script came from", () => {
    const src = "https://cdn.example.com/widget.js";
    expect([serverOrigin(undefined, src), serverOrigin("https://postbox.example.com/anything?x=1", src), serverOrigin("http://localhost:8788", src), serverOrigin("https://postbox.example.com:8443/", src)])
      .toEqual(["https://cdn.example.com", "https://postbox.example.com", "http://localhost:8788", "https://postbox.example.com:8443"]);
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "not a url", "/", "postbox.example.com", "", 5, null]) expect(serverOrigin(bad, src), String(bad)).toBe("https://cdn.example.com");
    expect(serverOrigin(undefined, "")).toBe("");
  });
});

group("widget launcher position", () => {
  it("puts the button in the corner of the mailbox settings, below the tester's own drag and above data-position", () => {
    expect([initialFab(null, "bottom-right"), initialFab(null, "bottom-left"), initialFab(null, "top-right"), initialFab(null, "top-left")])
      .toEqual([{ side: "right", y: 1 }, { side: "left", y: 1 }, { side: "right", y: 0 }, { side: "left", y: 0 }]);
    expect(initialFab('{"side":"left","y":0.3}', "bottom-right")).toEqual({ side: "left", y: 0.3 });
    expect(initialFab(null, "middle")).toEqual({ side: "right", y: FAB_REST });
    expect(initialFab(null, "constructor")).toEqual({ side: "right", y: FAB_REST });
    expect(initialFab(null, null)).toEqual({ side: "right", y: FAB_REST });
    const a = initialFab(null, "top-left");
    a.y = 0.5;
    expect(initialFab(null, "top-left").y).toBe(0); // a result can be changed without changing the next one
  });
});

// The loader is a classic script that dynamic-imports the panel; the test runs it in a sandbox with the import replaced by a stub.
group("widget loader", () => {
  const run = async (data: Record<string, string> = {}, existing: boolean | object = false) => {
    const { readFile } = await import("node:fs/promises");
    const src = await readFile(new URL("../public/widget.js", import.meta.url), "utf8");
    expect(src.match(/\bimport\(/g)).toHaveLength(1);
    const started: any[][] = [];
    const warned: string[] = [];
    const imported: string[] = [];
    const timers: (() => void)[] = [];
    const me = { src: "https://hub.example.com/widget.js", dataset: data };
    const win: any = existing === true ? { Postbox: { marker: true } } : existing ? { Postbox: existing } : {};
    const sandbox = {
      window: win, document: { currentScript: me, querySelector: () => null }, URL, setTimeout: (fn: () => void) => { timers.push(fn); },
      console: { warn: (m: string) => warned.push(m) },
      __import: (href: string) => { imported.push(href); return Promise.resolve({ start: (...a: any[]) => started.push(a) }); },
    };
    vm.runInNewContext(src.replace(/\bimport\(/, "__import("), sandbox);
    const loaded = () => new Promise((r) => setImmediate(r));
    return { win, started, warned, imported, timers, me, loaded };
  };

  it("with data-key, loads the panel at once and hands it the calls made before, in order, with their arguments", async () => {
    const w = await run({ key: "pbk_test" });
    w.win.Postbox.identify({ id: 7, email: "tester@example.com" });
    w.win.Postbox.setContext({ environment: "staging" });
    w.win.Postbox.setScreen("Cart");
    w.win.Postbox.open("idea");
    w.win.Postbox.reset();
    await w.loaded();
    expect(w.imported).toEqual(["https://hub.example.com/widget/app.js"]);
    expect(w.started).toHaveLength(1);
    const [script, queue, init] = w.started[0];
    expect(script).toBe(w.me);
    expect(init).toEqual({});
    expect(queue).toEqual([["identify", [{ id: 7, email: "tester@example.com" }]], ["setContext", [{ environment: "staging" }]], ["setScreen", ["Cart"]], ["open", ["idea"]], ["reset", []]]);
    expect(w.warned).toEqual([]);
  });

  it("has every host call from the first line, so a page can call it before anything loads", async () => {
    const w = await run({ key: "pbk_test" });
    for (const m of ["init", "identify", "setContext", "reset", "open", "setScreen"]) expect(typeof w.win.Postbox[m], m).toBe("function");
  });

  it("without data-key, waits for Postbox.init({ key, endpoint }), loads once, and passes the options on", async () => {
    const w = await run();
    w.win.Postbox.identify({ id: "u1" });
    await w.loaded();
    expect(w.imported).toEqual([]);
    w.win.Postbox.init({ key: "pbk_test", endpoint: "https://postbox.example.com" });
    w.win.Postbox.init({ key: "pbk_other" }); // the second call changes nothing
    await w.loaded();
    expect(w.imported).toHaveLength(1);
    expect(w.started[0][2]).toEqual({ key: "pbk_test", endpoint: "https://postbox.example.com" });
    expect(w.started[0][1]).toEqual([["identify", [{ id: "u1" }]]]);
    expect(w.warned).toEqual([]);
  });

  it("warns when init has no key, and when no key arrives at all", async () => {
    const w = await run();
    w.win.Postbox.init({});
    w.win.Postbox.init();
    expect(w.warned).toHaveLength(2);
    expect(w.imported).toEqual([]);
    w.timers.forEach((t) => t());
    expect(w.warned).toHaveLength(3);
    expect(w.warned[2]).toContain("data-key");
    const ok = await run({ key: "pbk_test" });
    ok.timers.forEach((t) => t()); // started: nothing to warn about
    expect(ok.warned).toEqual([]);
  });

  it("takes over the stub of a page that called Postbox before the async script ran, in order", async () => {
    // The stub of docs/web-widget.md: each call is kept as [method, args] in q.
    const stub = { q: [["init", [{ key: "pbk_early" }]], ["identify", [{ id: "42" }]], ["open", ["bug"]], ["unknown", [1]]] };
    const w = await run({}, stub);
    expect(w.win.Postbox).not.toBe(stub);
    await w.loaded();
    expect(w.imported).toHaveLength(1);
    expect(w.started[0][2]).toEqual({ key: "pbk_early" });
    expect(w.started[0][1]).toEqual([["identify", [{ id: "42" }]], ["open", ["bug"]]]);
    w.timers.forEach((t) => t());
    expect(w.warned).toEqual([]);
    const tag = await run({ key: "pbk_tag" }, { q: [["init", [{ key: "pbk_early" }]]] });
    await tag.loaded();
    expect(tag.started).toHaveLength(1);
    expect(tag.started[0][2]).toEqual({}); // the tag's data-key wins
  });

  it("does nothing when the page already has a Postbox, and keeps the tag's data-key when init comes too", async () => {
    const w = await run({ key: "pbk_test" }, true);
    expect(w.win.Postbox).toEqual({ marker: true });
    expect(w.imported).toEqual([]);
    const tag = await run({ key: "pbk_test" });
    tag.win.Postbox.init({ key: "pbk_other" });
    await tag.loaded();
    expect(tag.started).toHaveLength(1);
    expect(tag.started[0][2]).toEqual({});
  });

  it("never reads the page's own Postbox API as a promise: its calls return nothing", async () => {
    const w = await run({ key: "pbk_test" });
    expect([w.win.Postbox.identify({}), w.win.Postbox.setContext({}), w.win.Postbox.reset(), w.win.Postbox.open()]).toEqual([undefined, undefined, undefined, undefined]);
  });
});
