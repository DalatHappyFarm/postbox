import { describe as describeUa } from "./widget/lib.js";
import { cleanToken, STATUS_LABEL, KINDS, KIND_LABEL, PLATFORMS, PRIORITIES, priorityLabel, SORTS, TOKEN_KEY, migrateToken, firstLine, shortcutAction,
  decodeHash, encodeHash, stateQuery, listQuery, viewCount, inView, DEFAULT_STATE, nextAfter, stepId, progress, undoStack, undoGroups, groupByScreen, knownLabels,
  normalizeLabel, labelError, searchId, resizeDims, fitScale, clampView, zoomAt, relativeTime, stuckDays, logWhat, stepVerb, stepWhat, splitTitle, summary, contextRows, reporterRows, brief, briefMany, appendItems, thumbPath, moreBadge, buildLabel, widgetSnippet,
  COUNTERS, VIEW_WORD, rowTime, fmtTime, fullTime, threadItems, closedText, agentCounts, agentSummary, deviceRows, markDetail, briefLines,
  SETTINGS_TABS, MAX_CUSTOM_FIELDS, MAX_CHANNELS, MAX_STRINGS, BUILT_IN_FIELDS, FIELD_MODES, FIELD_SOURCES, FIELD_TYPES, POSITIONS, CHANNELS, settingsToDraft, draftToDocument, settingsChanged, duplicateString,
  splitLines, joinLines, countValue, isBuiltIn, customCount, moveItem, addCustomField, addChannel, savedChannel, secretState, settingsError, pathChain, errorTab, settingsHash, settingsRoute } from "/lib.js";

const $ = (id) => document.getElementById(id);
const store = {
  get: () => { try { return migrateToken(localStorage); } catch { return ""; } },
  set: (v) => { try { v ? localStorage.setItem(TOKEN_KEY, v) : localStorage.removeItem(TOKEN_KEY); } catch {} },
};
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const icon = (name) => {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("aria-hidden", "true");
  const u = document.createElementNS("http://www.w3.org/2000/svg", "use");
  u.setAttribute("href", `#i-${name}`);
  s.append(u);
  return s;
};
const btn = (label, { cls = "", ic = "", key = "", title = "", click } = {}) => {
  const b = el("button", cls);
  b.type = "button";
  if (ic) b.append(icon(ic));
  b.append(el("span", "", label));
  if (key) b.append(el("kbd", "", key));
  if (title || key) b.title = key ? `${title || label} (${key})` : title;
  if (click) b.addEventListener("click", click);
  return b;
};
const mobile = () => matchMedia("(max-width:699px)").matches;
const mac = /Mac|iPhone|iPad/.test(navigator.platform);
const typing = (t) => t instanceof HTMLElement && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) && !(t.type === "checkbox"));

let token = store.get();
let S = decodeHash(location.hash); // filters + open letter + triage flag, mirrored in the URL hash
let items = [], cursor = null, counts = { status: {}, screen: [] };
let projects = [], loadSeq = 0, detail = null, ready = false, knownCounts = false, knownProjects = false;
let picked = new Set(), lastPicked = null;
let tri = { total: 0, done: 0 };
const undo = undoStack();
const dirty = new Set(); // letters changed locally since their detail was requested
const details = new Map(); // id -> full letter (attachments, duplicates); refreshed on open

class AuthError extends Error {}

async function api(path, init = {}) {
  const res = await fetch(path, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.body && !(init.body instanceof FormData) ? { "content-type": "application/json" } : {}) } });
  if (res.status === 401) { signOut("This token was rejected. Paste the admin token again."); throw new AuthError(); }
  if (res.status === 403) { signOut("This token is not allowed in the dashboard. Paste the admin token; the agent token is only for the postbox command line."); throw new AuthError(); }
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).error || msg; } catch {}
    throw new Error(`${res.status} ${msg}`);
  }
  return res;
}
const getJson = async (path) => (await api(path)).json();
/** Server message without the status code, for toasts. */
const why = (e) => String(e.message).replace(/^\d{3} /, "");
const send = async (method, path, body) => (await api(path, { method, body: JSON.stringify(body) })).json();

function signOut(message = "") {
  // A paired phone's token is deleted on the server too; a failure does not stop the sign out.
  if (!message && token.startsWith("pbd_")) fetch("/api/devices/current", { method: "DELETE", headers: { authorization: `Bearer ${token}` }, keepalive: true }).catch(() => {});
  token = ""; store.set("");
  items = []; detail = null; picked.clear(); drops(true); hideSettings();
  document.querySelectorAll("dialog[open]").forEach((d) => d.close());
  $("app").hidden = true; $("login").hidden = false;
  const err = $("login-error");
  err.textContent = message; err.hidden = !message;
  $("token").value = ""; $("token").focus();
  document.title = "Postbox";
}

/* ---------- images: blob URLs cached per letter (the API needs the token header, so <img src> cannot point at it) ---------- */

const blobCache = new Map(); // path -> Promise<blob url | null>
/** Object URL of an image; "" when it is gone (404: the image storage deleted it after the mailbox's image retention), null when it could not be loaded. */
const blobUrl = (path) => {
  if (!blobCache.has(path)) blobCache.set(path, api(path).then((r) => r.blob()).then((b) => URL.createObjectURL(b)).catch((e) => (String(e?.message).startsWith("404 ") ? "" : null)));
  return blobCache.get(path);
};
const photoPaths = (i) => Array.from({ length: i.attachment_count || 0 }, (_, n) => `/api/feedback/${i.id}/attachments/${n}`);
/** Keep thumbs and the photos of the letters near the cursor; revoke the rest so memory stays flat. */
function drops(all = false) {
  const keep = new Set();
  if (!all) for (const id of [S.letter, ...neighbours(2)]) { const i = find(id); if (i) { photoPaths(i).forEach((p) => keep.add(p)); keep.add(thumbPath(i)); } }
  if (!all) for (const i of items) keep.add(thumbPath(i));
  for (const [p, pr] of blobCache) if (!keep.has(p)) { pr.then((u) => u && URL.revokeObjectURL(u)); blobCache.delete(p); }
}

/* ---------- lookups ---------- */

const find = (id) => items.find((i) => i.id === id) || (details.get(id) && details.get(id));
const boxName = (slug) => projects.find((p) => p.slug === slug)?.name || slug;
const ordered = () => (S.group ? groupByScreen(items).flatMap((g) => g.items) : items);
const orderedIds = () => ordered().map((i) => i.id);
function neighbours(n) {
  const ids = orderedIds(), i = ids.indexOf(S.letter);
  return i < 0 ? [] : ids.slice(i + 1, i + 1 + n);
}
const pill = (status) => el("span", `pill ${status}`, STATUS_LABEL[status] || status);
/** The letter's status; In progress with no change for a day or more says so, since the agent may have stopped. */
function statusPill(i) {
  const p = pill(i.status), d = stuckDays(i);
  if (d) {
    p.classList.add("stuck"); p.textContent += ` · ${d} d`;
    p.title = `No change for ${d} day${d === 1 ? "" : "s"}: the agent may have stopped. Open the letter and use Back to unread to hand it back.`;
  }
  return p;
}
const prio = (n) => (n == null || n === 2 ? null : el("span", `prio p${n}`, priorityLabel(n)));

/* ---------- URL hash ---------- */

function commit(push = false) {
  const h = encodeHash(S);
  if (h === (location.hash || "#/")) return;
  history[push ? "pushState" : "replaceState"](null, "", location.pathname + location.search + h);
}
const FILTER_KEYS = ["project", "status", "kind", "priority", "label", "source", "screen", "build", "q", "sort"];

function applyHash() {
  const pair = /^#pair=([0-9a-f]{32})$/.exec(location.hash)?.[1];
  if (pair) { claimPair(pair); return; } // a pairing link opened in a tab that already shows Postbox
  if (!ready) return;
  const box = settingsRoute(location.hash);
  if (box) { if (sv?.slug !== box) openSettings(box, false); return; }
  if (sv && !leaveSettings()) { history.pushState({ settings: true }, "", settingsHash(sv.slug)); return; } // Back with changes that are not saved
  const n = decodeHash(location.hash);
  const refilter = FILTER_KEYS.some((k) => n[k] !== S[k]);
  const letter = n.letter !== S.letter, tr = n.triage !== S.triage, group = n.group !== S.group;
  S = n;
  if (tr) setMode();
  if (refilter) { $("q").value = S.q; loadList(); renderFilters(); } else if (group) { renderList(); }
  if (letter || tr || refilter) showLetter();
  syncChrome();
}

function setFilter(patch) {
  const was = S.letter;
  S = { ...S, ...patch, letter: 0 };
  picked.clear(); lastPicked = null;
  commit(); syncChrome(); renderFilters(); loadList();
  if (was) showLetter();
}

/* ---------- menus: one popup at a time, for the filter chips, the thread header and the composer ---------- */

let menu = null; // {node, anchor}
const menuOutside = (e) => { if (menu && !menu.node.contains(e.target) && !menu.anchor.contains(e.target)) closeMenu(); };
function closeMenu(focus = false) {
  if (!menu) return;
  const { node, anchor } = menu;
  menu = null;
  node.remove(); anchor.setAttribute("aria-expanded", "false");
  document.removeEventListener("pointerdown", menuOutside, true);
  if (focus && anchor.isConnected) anchor.focus();
}
/** Entries: {h} a heading, {sep}, or {label, on?, n?, badge?, key?, danger?, click}; `on` (true or false) makes it a checked item. */
function openMenu(anchor, entries) {
  const toggle = menu?.anchor === anchor;
  closeMenu();
  if (toggle) return;
  const node = el("div", "menu"); node.setAttribute("role", "menu");
  for (const e of entries) {
    if (e.sep) { node.append(el("hr")); continue; }
    if (e.h) { node.append(el("div", "mh", e.h)); continue; }
    const b = el("button", `mi${e.danger ? " del" : ""}`); b.type = "button";
    b.setAttribute("role", e.on == null ? "menuitem" : "menuitemradio");
    if (e.on != null) b.setAttribute("aria-checked", String(!!e.on));
    const ck = el("span", "ck"); if (e.on) ck.append(icon("check"));
    b.append(ck, el("span", "nm", e.label));
    if (e.n != null) b.append(el("span", e.badge && e.n ? "bdg" : "count", String(e.n)));
    if (e.key) b.append(el("kbd", "", e.key));
    b.addEventListener("click", () => { closeMenu(); e.click(); });
    node.append(b);
  }
  node.addEventListener("keydown", (e) => {
    const list = [...node.querySelectorAll(".mi")], at = list.indexOf(document.activeElement);
    const go = { ArrowDown: (at + 1) % list.length, ArrowUp: (at - 1 + list.length) % list.length, Home: 0, End: list.length - 1 }[e.key];
    if (go != null) list[go]?.focus();
    else if (e.key === "Escape") closeMenu(true);
    else if (e.key === "Tab") { closeMenu(); return; }
    else return;
    e.preventDefault(); e.stopPropagation();
  });
  document.body.append(node);
  const r = anchor.getBoundingClientRect(), w = node.offsetWidth, h = node.offsetHeight;
  const left = anchor.dataset.align === "right" ? r.right - w : r.left;
  const room = innerHeight - r.bottom - 12, above = r.top - 12;
  const up = h > room && above > room;
  node.style.left = `${Math.max(8, Math.min(left, innerWidth - w - 8))}px`;
  node.style.maxHeight = `${Math.min(420, up ? above : room)}px`;
  node.style.top = up ? `${Math.max(8, r.top - 4 - Math.min(h, above))}px` : `${r.bottom + 4}px`;
  anchor.setAttribute("aria-expanded", "true");
  menu = { node, anchor };
  document.addEventListener("pointerdown", menuOutside, true);
  (node.querySelector('[aria-checked="true"]') || node.querySelector(".mi"))?.focus();
}
/** A button that opens a menu; `entries` is a function so the menu always shows the current state. */
function menuButton(b, entries) {
  b.type = "button"; b.setAttribute("aria-haspopup", "menu"); b.setAttribute("aria-expanded", "false");
  b.addEventListener("click", () => openMenu(b, entries()));
  return b;
}

/* ---------- list filters: status counters and chips ---------- */

const unreadBy = (p) => p.counts?.new || 0;
const unreadAll = () => projects.reduce((n, p) => n + unreadBy(p), 0);

function renderFilters() {
  $("counters").replaceChildren(...COUNTERS.map((c) => {
    const b = el("button"); b.type = "button"; b.setAttribute("aria-pressed", String(S.status === c.key));
    b.append(el("b", "", knownCounts ? String(viewCount(c.key, counts.status)) : "-"), document.createTextNode(c.label));
    b.addEventListener("click", () => setFilter({ status: c.key }));
    return b;
  }));
  const chip = (text, on, entries, ic) => {
    const b = el("button", `fchip${on ? " on" : ""}`);
    if (ic) b.append(icon(ic));
    b.append(el("span", "t", text));
    if (!ic) b.append(icon("down"));
    return menuButton(b, entries);
  };
  const pick = (key, value) => () => setFilter({ [key]: S[key] === value ? DEFAULT_STATE[key] : value });
  const anyOf = (key, label) => ({ label, on: !S[key], click: () => setFilter({ [key]: "" }) });
  const other = [["wont_fix", STATUS_LABEL.wont_fix], ["duplicate", STATUS_LABEL.duplicate], ["all", "All"]];
  const more = [...(other.find(([k]) => k === S.status) ? [other.find(([k]) => k === S.status)[1]] : []), ...(S.screen ? [S.screen] : []), ...(S.label ? [S.label] : []), ...(S.source ? [S.source === "web" ? "Added by hand" : "From testers"] : [])];
  const shownScreens = counts.screen.some((c) => c.screen === S.screen) || !S.screen ? counts.screen : [{ screen: S.screen, n: 0 }, ...counts.screen];
  const labels = [...new Set([...(S.label ? [S.label] : []), ...knownLabels(items)])];
  $("chips").replaceChildren(
    chip(S.project ? boxName(S.project) : "All mailboxes", !!S.project, () => [
      { label: "All mailboxes", on: !S.project, n: knownProjects ? unreadAll() : null, badge: true, click: () => setFilter({ project: "" }) },
      ...projects.map((p) => ({ label: p.name, on: S.project === p.slug, n: unreadBy(p), badge: true, click: () => setFilter({ project: p.slug }) })),
      ...(projects.length ? [{ sep: true }, { h: "Mailbox settings" }, ...settingsEntries()] : []),
    ]),
    chip(S.priority ? (S.priority === "none" ? "Not set" : priorityLabel(Number(S.priority))) : "Priority", !!S.priority, () => [
      anyOf("priority", "Any priority"),
      ...PRIORITIES.map((p) => ({ label: p.label, on: S.priority === String(p.n), click: pick("priority", String(p.n)) })),
      { label: "Not set", on: S.priority === "none", click: pick("priority", "none") },
    ]),
    chip(S.kind ? KIND_LABEL[S.kind] : "Kind", !!S.kind, () => [anyOf("kind", "Any kind"), ...KINDS.map((k) => ({ label: KIND_LABEL[k], on: S.kind === k, click: pick("kind", k) }))]),
    chip(more.length > 1 ? `${more.length} filters` : more[0] || "More", !!more.length, () => [
      { h: "Status" },
      ...other.map(([k, label]) => ({ label, on: S.status === k, n: knownCounts ? viewCount(k, counts.status) : null, click: () => setFilter({ status: S.status === k ? "open" : k }) })),
      ...(shownScreens.length ? [{ h: "Screen" }, ...shownScreens.map((c) => ({ label: c.screen, on: S.screen === c.screen, n: c.n, click: pick("screen", c.screen) }))] : []),
      ...(labels.length ? [{ h: "Label" }, ...labels.map((l) => ({ label: l, on: S.label === l, click: pick("label", l) }))] : []),
      { h: "Source" },
      ...[["app", "From testers"], ["web", "Added by hand"]].map(([k, label]) => ({ label, on: S.source === k, click: pick("source", k) })),
    ], "filter"),
  );
  document.title = unreadAll() ? `(${unreadAll()}) Postbox` : "Postbox";
}

async function loadProjects() {
  projects = await getJson("/api/projects");
  knownProjects = true;
  renderFilters();
}

/* ---------- list ---------- */

function setMsg(title, body, retry, action) {
  const m = $("list-msg");
  m.replaceChildren();
  if (title) m.append(el("span", "big", title));
  if (body) m.append(document.createTextNode(body));
  if (retry) { const b = el("button", "", "Try again"); b.type = "button"; b.addEventListener("click", () => loadList()); m.append(el("br"), b); }
  if (action) { const b = el("button", "", action.label); b.type = "button"; b.addEventListener("click", action.click); m.append(el("br"), b); }
}

function skeletons() {
  $("list").replaceChildren(...Array.from({ length: 9 }, () => { const s = el("li", "skel"); s.setAttribute("aria-hidden", "true"); const d = el("div"); d.append(el("b"), el("b"), el("b")); s.append(el("i"), d); return s; }));
}

async function loadList(more = false) {
  const seq = ++loadSeq;
  if (!more) { items = []; cursor = null; setMsg(""); skeletons(); $("more").hidden = true; $("sum").textContent = ""; renderBulk(); }
  $("list").setAttribute("aria-busy", "true");
  try {
    const r = await getJson(`/api/feedback?${stateQuery(S, { cursor: more ? cursor : "" })}`);
    if (seq !== loadSeq) return;
    cursor = r.next_cursor;
    if (r.counts) { counts = { status: r.counts.status || {}, screen: r.counts.screen || [] }; knownCounts = true; }
    items = more ? appendItems(items, r.items) : r.items;
    $("more").hidden = !cursor;
    renderList(); renderFilters();
    if (!more) { const t = tri.pending; tri.pending = false; if (t) startTriage(true); }
  } catch (e) {
    if (e instanceof AuthError || seq !== loadSeq) return;
    $("list").replaceChildren();
    setMsg("Could not load letters.", `${e.message}. Check your connection, then try again.`, true);
  } finally { if (seq === loadSeq) $("list").removeAttribute("aria-busy"); }
}

/** Refresh counts only (one cheap request) after changes, so the rail stays true without reloading the list. */
let countTimer = 0;
function refreshCounts() {
  clearTimeout(countTimer);
  countTimer = setTimeout(async () => {
    try {
      const [r, p] = await Promise.all([getJson(`/api/feedback?${stateQuery(S, { limit: 1 })}`), getJson("/api/projects")]);
      if (r.counts) counts = { status: r.counts.status || {}, screen: r.counts.screen || [] };
      projects = p; knownProjects = knownCounts = true; renderFilters(); renderSummary();
    } catch {}
  }, 250);
}

function emptyCopy() {
  const filtered = FILTER_KEYS.some((k) => k !== "sort" && S[k] !== DEFAULT_STATE[k]);
  if (S.q) return ["No letter matches this search.", "Try fewer words, or clear the search."];
  const box = projects.find((p) => p.slug === S.project);
  if (box && Object.values(box.counts || {}).every((n) => !n)) {
    return ["No letters in this mailbox yet.", "On a website, paste the widget snippet into the page's <head>. In an app, use the React Native kit with this mailbox's key. You can also add a letter by hand with New letter.", false,
      { label: "Copy website snippet", click: () => copyText(widgetSnippet(location.origin, box.public_key), "Snippet copied. Paste it into the <head> of the site.") }];
  }
  if (filtered && S.status === "new" && !S.screen && !S.label) return ["All caught up.", "No unread letters here. New feedback lands in this mailbox, or add one with New letter."];
  if (filtered) return ["No letters match these filters.", "Remove a filter above to see more."];
  return ["No letters yet.", "When someone sends feedback it lands here. You can also add one by hand with New letter."];
}

function chipFor(k, label, clear) {
  const b = el("button", "chip");
  b.type = "button"; b.title = `Remove ${label}`;
  b.append(el("span", "", label), icon("x"));
  b.addEventListener("click", clear);
  return b;
}
/** Filters without a chip of their own (a build, from the URL) stay removable here. */
function renderActive() {
  const box = $("active");
  box.hidden = !S.build;
  box.replaceChildren(...(S.build ? [chipFor("build", `Build ${S.build}`, () => setFilter({ build: "" }))] : []));
}

function renderSummary() {
  const total = viewCount(S.status, counts.status), word = VIEW_WORD[S.status] ?? "";
  const plain = !S.screen && !S.label && !S.source && !S.priority && !S.build && !S.q;
  $("sum").textContent = !items.length ? "" : plain && total > items.length ? `${items.length} of ${total} ${word}letters` : `${items.length}${cursor ? "+" : ""} ${word}letter${items.length === 1 ? "" : "s"}`;
}

const seen = new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) {
    seen.unobserve(e.target);
    const i = items.find((x) => x.id === Number(e.target.dataset.id));
    const path = i && thumbPath(i);
    if (!path) continue;
    blobUrl(path).then((u) => { const box = e.target.querySelector(".thumbbox"); if (u && box) box.replaceChildren(Object.assign(el("img", "thumb"), { src: u, alt: "" }), ...box.querySelectorAll(".badge")); });
  }
}, { root: $("rows"), rootMargin: "200px" });

function rowEl(i) {
  const li = el("li", `row${i.status === "new" ? " unread" : ""}${picked.has(i.id) ? " picked" : ""}`);
  li.dataset.id = i.id;
  if (i.id === S.letter) li.setAttribute("aria-current", "true");
  if (i.status === "new") { const d = el("span", "dot"); d.setAttribute("role", "img"); d.setAttribute("aria-label", "Unread"); d.title = "Unread"; li.append(d); }
  const cb = el("label", "cb"); const ck = el("input"); ck.type = "checkbox"; ck.checked = picked.has(i.id);
  ck.setAttribute("aria-label", `Select letter ${i.id}`);
  ck.addEventListener("click", (e) => { e.stopPropagation(); pick(i.id, e.shiftKey); });
  cb.addEventListener("click", (e) => e.stopPropagation());
  cb.append(ck);
  if (i.attachment_count) {
    const box = el("div", "thumbbox");
    box.append(el("div", "thumb"));
    if (moreBadge(i)) box.append(el("span", "badge", moreBadge(i)));
    li.append(cb, box);
  } else { const n = el("div", "noshot"); n.append(icon("mail")); li.append(cb, n); }
  const body = el("div", "body");
  const r1 = el("div", "r1");
  const first = el("a", "first", summary(i.text) || "(no text)");
  first.href = encodeHash({ ...S, letter: i.id });
  const when = el("time", "when", rowTime(i.created_at)); when.title = fullTime(i.created_at);
  r1.append(first, when);
  const r2 = el("div", "r2");
  if (i.status !== "new") r2.append(statusPill(i));
  const p = prio(i.priority); if (p) r2.append(p);
  r2.append(el("span", "box", boxName(i.project)), el("span", "sep"), el("span", "kind", KIND_LABEL[i.kind] || i.kind));
  body.append(r1, r2);
  li.append(body);
  li.addEventListener("click", (e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); openLetter(i.id, true); });
  if (i.attachment_count) seen.observe(li);
  return li;
}

function renderList() {
  const ul = $("list");
  seen.disconnect();
  renderActive(); renderSummary();
  $("group").setAttribute("aria-pressed", String(S.group));
  $("pick-all").checked = items.length > 0 && items.every((i) => picked.has(i.id));
  if (!items.length) { ul.replaceChildren(); setMsg(...emptyCopy()); renderBulk(); return; }
  setMsg("");
  if (S.group) {
    ul.replaceChildren(...groupByScreen(items).flatMap((g) => {
      const h = el("li", "group");
      h.setAttribute("role", "presentation");
      h.append(el("span", "", g.screen || "No screen"), el("span", "count zero", String(g.items.length)));
      return [h, ...g.items.map(rowEl)];
    }));
  } else ul.replaceChildren(...items.map(rowEl));
  renderBulk();
  drops();
}

function paintRow(id) {
  const old = $("list").querySelector(`[data-id="${id}"]`), i = items.find((x) => x.id === id);
  if (old && i) old.replaceWith(rowEl(i));
}
function markCurrent() {
  for (const li of $("list").querySelectorAll("li.row")) { if (Number(li.dataset.id) === S.letter) li.setAttribute("aria-current", "true"); else li.removeAttribute("aria-current"); }
  $("list").querySelector(`[data-id="${S.letter}"]`)?.scrollIntoView({ block: "nearest" });
}

/* ---------- selection and the bulk bar ---------- */

function pick(id, range = false) {
  const ids = orderedIds();
  if (range && lastPicked != null && ids.includes(lastPicked)) {
    const [a, b] = [ids.indexOf(lastPicked), ids.indexOf(id)].sort((x, y) => x - y);
    for (const x of ids.slice(a, b + 1)) picked.add(x);
  } else if (picked.has(id)) picked.delete(id); else picked.add(id);
  lastPicked = id;
  for (const li of $("list").querySelectorAll("li.row")) { const on = picked.has(Number(li.dataset.id)); li.classList.toggle("picked", on); li.querySelector("input").checked = on; }
  $("pick-all").checked = items.length > 0 && items.every((i) => picked.has(i.id));
  renderBulk();
}

function bulkItems() { return ordered().filter((i) => picked.has(i.id)); }

function renderBulk() {
  const bar = $("bulk");
  picked = new Set([...picked].filter((id) => items.some((i) => i.id === id)));
  bar.hidden = !picked.size;
  $("list-pane").classList.toggle("has-bulk", !!picked.size);
  if (!picked.size) { bar.replaceChildren(); return; }
  const n = picked.size, sel = bulkItems();
  const status = el("select"); status.setAttribute("aria-label", "Set status of selected letters");
  status.append(new Option("Status...", ""), ...["new", "ready", "doing", "done", "wont_fix"].map((s) => new Option(STATUS_LABEL[s], s)));
  status.addEventListener("change", () => { if (status.value) act(bulkItems().map((i) => i.id), { status: status.value }, { verb: `${n} letters set to ${STATUS_LABEL[status.value]}` }); });
  const pr = el("select"); pr.setAttribute("aria-label", "Set priority of selected letters");
  pr.append(new Option("Priority...", ""), ...PRIORITIES.map((p) => new Option(p.label, String(p.n))), new Option("Clear", "none"));
  pr.addEventListener("change", () => { if (pr.value) act(bulkItems().map((i) => i.id), { priority: pr.value === "none" ? null : Number(pr.value) }, { verb: `Priority set on ${n} letters` }); });
  const lab = el("input"); lab.setAttribute("aria-label", "Add a label to selected letters"); lab.placeholder = "+ label"; lab.setAttribute("list", "labels-all"); lab.maxLength = 40; lab.autocomplete = "off";
  lab.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    const l = normalizeLabel(lab.value);
    if (!l) { toast("Use letters, digits and dashes."); return; }
    act(bulkItems().map((i) => i.id), { labels_add: [l] }, { verb: `Label ${l} added to ${n} letters` });
  });
  const dl = el("datalist"); dl.id = "labels-all"; dl.append(...knownLabels(items).map((l) => new Option(l)));
  const sendBtn = btn("Send to agent queue", { cls: "primary", ic: "send", click: () => act(bulkItems().map((i) => i.id), { status: "ready" }, { verb: `${n} letters sent to the agent queue` }) });
  const dup = btn("Duplicate...", { ic: "dup", title: "Mark the selected letters as duplicates of another letter", click: () => pickDuplicate(sel.map((i) => i.id)) });
  const copy = btn(`Copy brief (${n})`, { ic: "copy", title: `Copy one brief for ${n} letter${n === 1 ? "" : "s"}`, click: () => copyText(briefMany(sel), `Brief for ${n} letters copied`) });
  const clear = btn("Clear", { cls: "ghost", ic: "x", click: () => { picked.clear(); renderList(); } });
  const delBtn = btn("Delete", { cls: "del", ic: "trash", title: `Delete ${n} letter${n === 1 ? "" : "s"} and their photos; Undo for 5 seconds`, click: () => deleteLetters(sel.map((i) => i.id)) });
  const lead = el("strong", "bulk-n", `${n} selected`);
  const g1 = el("div", "bulk-g"); g1.append(lead, delBtn, clear);
  const g2 = el("div", "bulk-g grid2c"); g2.append(status, pr, lab, dl, dup);
  const g3 = el("div", "bulk-g"); g3.append(copy, sendBtn);
  bar.replaceChildren(g1, g2, g3);
}

async function copyText(text, done) {
  try { await navigator.clipboard.writeText(text); toast(done); } catch { toast("Copy failed: the browser blocked the clipboard."); }
}

/* ---------- toast with undo ---------- */

let toastTimer = 0;
function toast(msg, onUndo, ms = 7000) {
  const t = $("toast");
  clearTimeout(toastTimer);
  t.replaceChildren(el("span", "", msg));
  if (onUndo) t.append(btn("Undo", { cls: "tundo", key: "z", click: doUndo }));
  t.hidden = false; t.style.bottom = "20px";
  // sit above a bar that would cover it (bulk bar, sticky decision bar on narrow panes)
  const tr = t.getBoundingClientRect();
  for (const bar of [$("bulk"), document.querySelector(".comp"), document.querySelector(".sbar")]) {
    const r = bar && !bar.hidden ? bar.getBoundingClientRect() : null;
    if (r && r.height && r.left < tr.right && r.right > tr.left && r.top < tr.bottom && r.bottom > tr.top) t.style.bottom = `${innerHeight - r.top + 12}px`;
  }
  toastTimer = setTimeout(() => { t.hidden = true; }, onUndo ? ms : 3500);
}

/* ---------- actions: one path for single, bulk and triage ---------- */

const PATCH_FIELDS = ["status", "note", "priority", "labels", "duplicate_of", "facts_confirmed"];

/** Local effect of a patch; labels_add / labels_remove only exist on bulk. */
function applyLocal(i, patch) {
  const was = { status: i.status, note: i.note, facts: i.facts_confirmed === true };
  // The server's rule for the owner's word on the facts: another decision text or a status other than ready and doing drops it, a Ready decision sets it.
  if ("note" in patch && patch.note !== i.note) i.facts_confirmed = false;
  if (patch.status) i.facts_confirmed = patch.status === "ready" ? patch.facts_confirmed === true : patch.status === "doing" ? !!i.facts_confirmed : false;
  if (patch.status) i.status = patch.status;
  if ("note" in patch) i.note = patch.note;
  if ("priority" in patch) i.priority = patch.priority;
  if ("duplicate_of" in patch) { i.duplicate_of = patch.duplicate_of; if (patch.duplicate_of != null) { i.status = "duplicate"; i.facts_confirmed = false; } }
  if (patch.status && patch.status !== "duplicate" && !("duplicate_of" in patch)) i.duplicate_of = null;
  if (patch.labels) i.labels = [...patch.labels];
  if (patch.labels_add) i.labels = [...new Set([...(i.labels || []), ...patch.labels_add])];
  if (patch.labels_remove) i.labels = (i.labels || []).filter((l) => !patch.labels_remove.includes(l));
  // With the server's events, show the decision in the thread at once; refreshEvents swaps in the real list.
  const status = i.status !== was.status ? i.status : null, note = "note" in patch && i.note !== was.note ? i.note ?? "" : null, facts = i.facts_confirmed === true;
  if (Array.isArray(i.events) && (status || note != null || facts !== was.facts)) i.events = [...i.events, { id: -Date.now(), at: new Date().toISOString(), actor: "owner", status, note, agent_note: null, facts: status === "ready" || facts !== was.facts ? facts : null }];
}
const snap = (i) => Object.fromEntries(["id", ...PATCH_FIELDS].map((k) => [k, Array.isArray(i[k]) ? [...i[k]] : i[k] ?? null]));

/** The bulk endpoint takes at most 200 ids per call. */
const bulk = async (ids, patch) => { for (let k = 0; k < ids.length; k += 200) await send("POST", "/api/feedback/bulk", { ids: ids.slice(k, k + 200), patch }); };

/** Send a patch for letters. `advance` moves the reading pane to the next letter when the letter leaves the list. */
async function remote(ids, patch) {
  const only = ["status", "priority", "labels_add", "labels_remove"];
  if (ids.length > 1 && Object.keys(patch).every((k) => only.includes(k))) return bulk(ids, patch);
  await Promise.all(ids.map((id) => {
    const p = { ...patch };
    if (p.labels_add || p.labels_remove) { const l = (find(id)?.labels || []); p.labels = l; delete p.labels_add; delete p.labels_remove; }
    return send("PATCH", `/api/feedback/${id}`, p);
  }));
}

async function act(ids, patch, { verb, advance = false, counts: decided = false, draft = null } = {}) {
  const targets = ids.map((id) => find(id)).filter(Boolean);
  if (!targets.length) return;
  const before = targets.map(snap);
  const wasOpen = ids.includes(S.letter), origin = S.letter;
  const order = orderedIds();
  const nextId = advance && wasOpen ? nextAfter(order, S.letter, ids.length === 1 && inView(S.status, patchStatus(targets[0], patch))) : null;
  // optimistic: change the local copies first so the keyboard flow never waits for the network
  const removed = [];
  for (const i of targets) {
    dirty.add(i.id);
    applyLocal(i, patch);
    const d = details.get(i.id); if (d && d !== i) applyLocal(d, patch);
    if (!inView(S.status, i.status)) removed.push({ item: i, index: items.indexOf(i) });
  }
  removed.sort((a, b) => a.index - b.index);
  items = items.filter((i) => !removed.some((r) => r.item === i));
  for (const r of removed) picked.delete(r.item.id);
  if (removed.length) renderList(); else for (const i of targets) paintRow(i.id);
  if (decided) tri.done += 1;
  if (nextId != null) openLetter(nextId); else if (wasOpen) paintLetter();
  syncChrome();
  try {
    await remote(ids, patch);
  } catch (e) {
    if (e instanceof AuthError) return;
    for (const i of targets) { Object.assign(i, before.find((b) => b.id === i.id)); }
    if (draft) { drafts.set(draft.id, draft.text); keepDrafts(); } // the typed text comes back with the box
    for (const r of removed.sort((a, b) => a.index - b.index)) items.splice(Math.min(r.index, items.length), 0, r.item);
    if (decided) tri.done -= 1;
    renderList();
    if (wasOpen && S.letter !== origin) openLetter(origin); else if (S.letter) paintLetter();
    syncChrome();
    toast(`Could not save the change: ${why(e)}. Nothing was changed.`);
    return;
  }
  undo.push({ before, patch, removed, decided });
  toast(verb, true);
  refreshCounts(); refreshEvents(ids);
  if (nextId != null && removed.length) topUp();
}

/** Swap the thread's local events for the server's list (ids and times) once the server has the change. */
async function refreshEvents(ids) {
  for (const id of ids) {
    const i = find(id);
    if (!Array.isArray(i?.events)) continue;
    try {
      const { events } = await getJson(`/api/feedback/${id}`);
      if (!Array.isArray(events)) continue;
      for (const x of [find(id), details.get(id)]) if (x) x.events = events;
      if (detail?.id === id && S.letter === id) paintMsgs();
    } catch {}
  }
}

/* ---------- delete: sent when the toast ends, so Undo only puts the letters back ---------- */

const DELETE_DELAY = 5000;
let pendingDel = null;

function deleteLetters(ids) {
  const targets = ids.map((id) => find(id)).filter(Boolean);
  if (!targets.length) return;
  flushDelete(); // an earlier delete goes now
  const gone = targets.map((i) => i.id);
  const wasOpen = gone.includes(S.letter), origin = S.letter;
  const nextId = wasOpen ? nextAfter(orderedIds().filter((id) => id === origin || !gone.includes(id)), origin, false) : null;
  const removed = targets.map((item) => ({ item, index: items.indexOf(item) })).sort((a, b) => a.index - b.index);
  items = items.filter((i) => !gone.includes(i.id));
  for (const id of gone) picked.delete(id);
  const decided = S.triage && wasOpen;
  if (decided) tri.done += 1;
  renderList();
  if (nextId != null) openLetter(nextId); else if (wasOpen) closeLetter();
  syncChrome();
  const e = { kind: "delete", ids: gone, removed, origin: wasOpen ? origin : 0, decided, sent: false, timer: 0 };
  e.timer = setTimeout(flushDelete, DELETE_DELAY);
  pendingDel = e;
  undo.push(e);
  toast(gone.length === 1 ? `Deleted #${gone[0]}` : `Deleted ${gone.length} letters`, true, DELETE_DELAY);
}

async function flushDelete(keepalive = false) {
  const e = pendingDel;
  if (!e) return;
  pendingDel = null; clearTimeout(e.timer); e.sent = true;
  try {
    for (let k = 0; k < e.ids.length; k += 200) await api("/api/feedback/delete", { method: "POST", body: JSON.stringify({ ids: e.ids.slice(k, k + 200) }), keepalive });
  } catch (err) {
    if (err instanceof AuthError) return;
    restoreDeleted(e);
    toast(`Could not delete: ${why(err)}. The letters are back.`);
    return;
  }
  for (const id of e.ids) details.delete(id);
  refreshCounts();
}

function restoreDeleted(e) {
  for (const r of e.removed) if (!items.includes(r.item)) items.splice(Math.min(r.index, items.length), 0, r.item);
  if (e.decided) tri.done = Math.max(0, tri.done - 1);
  renderList();
  if (e.origin) openLetter(e.origin);
  syncChrome();
}
// Leaving the page sends a waiting delete at once (keepalive lets it outlive the page).
addEventListener("pagehide", () => flushDelete(true));

const patchStatus = (i, p) => (p.duplicate_of != null ? "duplicate" : p.status || i.status);

async function doUndo() {
  let e = undo.pop();
  while (e?.kind === "delete" && e.sent) e = undo.pop(); // already deleted for good
  if (!e) { toast("Nothing to undo."); return; }
  if (e.kind === "delete") { clearTimeout(e.timer); pendingDel = null; restoreDeleted(e); toast("Undone."); return; }
  for (const r of e.removed) if (!items.includes(r.item)) items.splice(Math.min(r.index, items.length), 0, r.item);
  const live = e.before.map((b) => find(b.id)).filter(Boolean); // after the letters are back in the list: find() then returns the list's copy, not a stale detail copy
  const groups = undoGroups(e.before, e.patch);
  for (const i of live) { const b = e.before.find((x) => x.id === i.id); Object.assign(i, b); const d = details.get(i.id); if (d) Object.assign(d, b); }
  if (e.decided) tri.done = Math.max(0, tri.done - 1);
  renderList();
  if (e.before.length === 1) openLetter(e.before[0].id); else paintLetter();
  for (const b of e.before) dirty.add(b.id); // opening the letter asked the server before the patches below land: keep the restored fields over that stale answer
  syncChrome();
  try {
    for (const g of groups) {
      const onlyStatus = g.ids.length > 1 && Object.keys(g.prev).every((k) => k === "status" || (k === "duplicate_of" && g.prev.duplicate_of === null)) && g.prev.status;
      if (onlyStatus) await bulk(g.ids, { status: g.prev.status });
      else await Promise.all(g.ids.map((id) => send("PATCH", `/api/feedback/${id}`, g.prev)));
    }
    toast("Undone.");
  } catch (err) {
    if (!(err instanceof AuthError)) toast(`Could not undo: ${why(err)}. Reload to see the real state.`);
  }
  refreshCounts(); refreshEvents(e.before.map((b) => b.id));
}

/** In triage keep a few letters ahead of the cursor so the queue never runs dry mid-session. */
let moreBusy = false;
function topUp() {
  if (!cursor || moreBusy || neighbours(6).length >= 6) return;
  moreBusy = true;
  loadList(true).finally(() => { moreBusy = false; });
}

/* ---------- reading pane: the letter with its tabs, the thread with the agent, and the composer ---------- */

const photosOf = (i) => photoPaths(i);
let shown = null; // {id, idx} the photo on show, kept while the same letter repaints
let tab = "letter"; // letter | data | brief; back to the letter when another letter opens
let paintedId = 0; // the letter the panes show
// Text typed in the composer and not sent yet, per letter. It lives in the browser (a reload in the same tab keeps it); the server gets it with Ready.
const drafts = new Map(Object.entries((() => { try { return JSON.parse(sessionStorage.getItem("postbox_drafts")) || {}; } catch { return {}; } })()).map(([k, v]) => [Number(k), v]));
const keepDrafts = () => { try { sessionStorage.setItem("postbox_drafts", JSON.stringify(Object.fromEntries([...drafts].slice(-50)))); } catch {} };

/** One message in the letter pane (placeholder, skeleton, error) and no thread. */
function setPane(node) {
  $("detail").classList.add("none");
  $("letter").replaceChildren(node); $("thread").replaceChildren();
  paintedId = 0;
}

function showLetter() {
  const id = S.letter;
  if (!id) { shown = null; detail = null; setPane(placeholder()); $("shell").classList.remove("open"); return; }
  $("shell").classList.add("open");
  const i = find(id);
  detail = i || null;
  if (i) paintLetter(true);
  else { const sk = el("div", "skeleton-detail"); sk.setAttribute("aria-busy", "true"); sk.append(el("i"), el("i"), el("i")); setPane(sk); }
  dirty.delete(id);
  getJson(`/api/feedback/${id}`).then((d) => {
    if (S.letter !== id) return;
    if (dirty.has(id)) for (const k of PATCH_FIELDS) delete d[k];
    details.set(id, d);
    const li = items.find((x) => x.id === id);
    if (li) Object.assign(li, { ...d, attachments: undefined, duplicates: undefined });
    detail = Object.assign(li || d, { attachments: d.attachments, duplicates: d.duplicates, locale: d.locale, updated_at: d.updated_at });
    paintLetter(!i);
  }).catch((e) => {
    if (e instanceof AuthError || S.letter !== id || i) return;
    const m = el("div", "empty");
    const gone = e.message.startsWith("404");
    m.append(el("strong", "", gone ? "This letter no longer exists." : "Could not open this letter."),
      el("span", "", gone ? "It may have been cleaned up. Pick another from the list." : `${e.message}. Check your connection, then try again.`));
    if (!gone) { const b = el("button", "", "Try again"); b.type = "button"; b.addEventListener("click", showLetter); m.append(b); }
    setPane(m);
  });
  markCurrent(); topUp();
  // warm the next letters so the next key press shows its photo at once
  for (const nid of neighbours(2)) { const n = find(nid); if (n) { photoPaths(n).slice(0, 1).forEach(blobUrl); } }
}

function placeholder() {
  const d = el("div", "empty");
  const mark = el("img", "mark"); mark.src = "/brand/mark.png"; mark.alt = "";
  d.append(mark, el("strong", "", "Select a letter"), el("span", "", "Pick one from the list to read it, or start triage to go through the unread ones. Press ? for keyboard shortcuts."));
  return d;
}

function openLetter(id, push = false) {
  if (S.letter !== id) { saveDraft(); S.letter = id; commit(push && mobile()); }
  showLetter(); syncChrome();
}
function closeLetter() { saveDraft(); S.letter = 0; commit(); showLetter(); syncChrome(); }

/** Is the owner's word on the facts in force: a Ready or In progress letter whose Ready decision confirmed them. */
const factsOn = (i) => !!i.facts_confirmed && (i.status === "ready" || i.status === "doing");

/** Keep what is typed in the composer, so another letter, a repaint or a reload does not lose it. Nothing goes to the server until Ready. */
function saveDraft() {
  const t = $("decision");
  if (!t || !detail || String(detail.id) !== t.dataset.id) return;
  if (t.value.trim()) drafts.set(detail.id, t.value); else drafts.delete(detail.id);
  keepDrafts();
}

/** Repaint the letter, the thread and the composer; scroll and the typed text stay when it is the same letter. */
function paintLetter(fresh = false) {
  const i = detail; if (!i) return;
  const first = paintedId !== i.id, same = !fresh && !first;
  if (first) tab = "letter";
  const box = $("decision"), mine = box && box.dataset.id === String(i.id);
  const text = same && mine ? box.value : drafts.get(i.id) ?? "";
  const focus = same && mine && document.activeElement === box ? [box.selectionStart, box.selectionEnd] : null;
  const keep = same ? { d: $("detail").scrollTop, l: $("lbody")?.scrollTop, t: $("tscroll")?.scrollTop, n: $("tscroll")?.querySelectorAll(".tev,.tmsg").length } : null;
  paintedId = i.id;
  $("detail").classList.remove("none");
  paintPane();
  $("thread").replaceChildren(threadHead(i), threadBody(i), composer(i, text));
  if (keep) { $("detail").scrollTop = keep.d; if ($("lbody")) $("lbody").scrollTop = keep.l; if (keep.n === $("tscroll").querySelectorAll(".tev,.tmsg").length) $("tscroll").scrollTop = keep.t; else $("tscroll").scrollTop = $("tscroll").scrollHeight; }
  else { $("detail").scrollTop = 0; $("tscroll").scrollTop = $("tscroll").scrollHeight; }
  if (fresh) $("announce").textContent = `Letter ${i.id}: ${firstLine(i.text)}${S.triage ? `. ${Math.max(0, tri.total - tri.done)} left` : ""}`;
  if (focus) { $("decision")?.focus(); $("decision")?.setSelectionRange(...focus); }
}

/** The letter pane alone: header, tabs and the tab's content. */
function paintPane() {
  const i = detail; if (!i) return;
  const body = el("div", "lbody"); body.id = "lbody"; body.setAttribute("role", "tabpanel"); body.setAttribute("aria-labelledby", `tab-${tab}`);
  body.append(tab === "data" ? dataTab(i) : tab === "brief" ? briefTab(i) : letterTab(i));
  $("letter").replaceChildren(letterHead(i), body);
}

function letterHead(i) {
  const head = el("div", "lh"), row = el("div", "lh1");
  const back = btn("Letters", { cls: "back ghost", ic: "back", click: () => (S.triage ? exitTriage() : closeLetter()) });
  back.setAttribute("aria-label", S.triage ? "Leave triage" : "Back to the letters");
  const copy = btn("Copy for agent", { cls: "copy ghost", ic: "copy", title: "Copy this letter as a brief for the agent", click: () => copyText(brief(i), "Brief copied") });
  copy.setAttribute("aria-label", "Copy for agent");
  row.append(back, el("h2", "", `#${i.id} · ${boxName(i.project)}`), ...(i.status === "new" ? [] : [statusPill(i)]), el("span", "kind", KIND_LABEL[i.kind] || i.kind));
  if (i.source === "web") row.append(el("span", "ltag", "added by hand"));
  const facts = el("span", "ltag facts-tag", "facts confirmed"); facts.hidden = !factsOn(i);
  row.append(facts, el("span", "spacer"), copy);
  const c = agentCounts(i), tabs = el("div", "tabs"); tabs.setAttribute("role", "tablist"); tabs.setAttribute("aria-label", "Letter views");
  const keys = ["letter", "data", "brief"];
  for (const [k, label] of [["letter", "Letter"], ["data", "Agent data"], ["brief", "Brief"]]) {
    const b = el("button", "", label); b.type = "button"; b.id = `tab-${k}`; b.setAttribute("role", "tab"); b.setAttribute("aria-selected", String(tab === k)); b.setAttribute("aria-controls", "lbody"); b.tabIndex = tab === k ? 0 : -1;
    if (k === "data" && c.total) b.append(el("span", `n${c.bad ? " err" : ""}`, String(c.total)));
    b.addEventListener("click", () => setTab(k));
    b.addEventListener("keydown", (e) => { const n = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (n) { e.preventDefault(); setTab(keys[(keys.indexOf(k) + n + 3) % 3]); } });
    tabs.append(b);
  }
  head.append(row, tabs);
  return head;
}
function setTab(k) { tab = k; paintPane(); $(`tab-${k}`)?.focus(); }

/** The Letter tab: what the tester wrote and showed, one line of context, and a way to the Agent data tab. */
function letterTab(i) {
  const w = el("div", "lwrap");
  const { title, body } = splitTitle(i.text);
  if (title) w.append(el("h1", "ltitle", title));
  if (body) w.append(el("p", title ? "ltext" : "ltext strong", body));
  if (i.attachment_count) w.append(photoArea(i));
  const rows = contextRows(i), row = (k) => rows.find((r) => r.k === k);
  const cl = el("div", "cline"), part = (ic, ...kids) => { const s = el("span"); s.append(icon(ic), ...kids); cl.append(s); return s; };
  const page = row("Page"), screen = row("Screen"), device = row("Device");
  if (page) part("link", Object.assign(el("a", "", page.v), { href: page.href, target: "_blank", rel: "noopener noreferrer", title: page.href }));
  else if (screen) part("phone", screen.v);
  if (device) part("device", device.v);
  if (i.created_at) { const t = part("clock", fmtTime(i.created_at, Date.now(), true)); t.title = fullTime(i.created_at); }
  if (cl.children.length) w.append(cl);
  const who = reporterRows(i);
  if (who.length) { const dl = el("dl", "rfields"); for (const r of who) dl.append(el("dt", "", r.k), el("dd", "", r.v)); w.append(dl); }
  const sum = agentSummary(i);
  if (sum.length) {
    const b = el("button", "alink"); b.type = "button";
    const txt = el("span"); txt.append(el("b", "", "Agent data: "));
    sum.forEach((p, n) => { if (n) txt.append(" · "); txt.append(p.err ? el("span", "err", p.text) : p.text); });
    b.append(icon("cpu"), txt, icon("next"));
    b.addEventListener("click", () => setTab("data"));
    w.append(b);
  }
  return w;
}

/** The Agent data tab: what the agent reads besides the words, as plain tables. */
function dataTab(i) {
  const w = el("div", "ad");
  const table = (cls, rows) => { const t = el("table", cls), tb = el("tbody"); for (const cells of rows) { const tr = el("tr"); for (const c of cells) { const td = el("td", c.cls); td.append(...[].concat(c.kids)); tr.append(td); } tb.append(tr); } t.append(tb); return t; };
  const section = (title, n, ...kids) => { const s = el("section"), h = el("h3", "", title); if (n != null) h.append(el("span", "muted", String(n))); s.append(h, ...kids); w.append(s); };
  const timed = (rows) => table("", rows.map(([k, what, secs, cls]) => [{ cls: "k", kids: k }, { cls, kids: what }, { cls: "s", kids: `${secs} s` }]));
  if (i.marks?.length) {
    section("Marked on the page", i.marks.length, table("mk", i.marks.map((m, n) => {
      const d = markDetail(m), code = Object.assign(el("code", "", m.selector), { title: m.html || "" });
      const head = m.type === "area" ? [`area ${d.box}, inside `, code] : [code, ...(m.text ? [` "${m.text}"`] : [])];
      const sub = (m.type === "area" ? [d.style] : [d.box, d.style]).filter(Boolean).join(" · ");
      return [{ kids: el("span", "num", String(n + 1)) }, { kids: [...head, ...(sub ? [Object.assign(el("div", "sub"), { textContent: sub })] : [])] }];
    })));
  }
  if (i.trail?.length) section("Steps before sending", i.trail.length, timed(i.trail.map((s) => [stepVerb(s), stepWhat(s), s.seconds_before])));
  if (i.logs?.length) section("Page errors and failed requests", i.logs.length, timed(i.logs.map((e) => [e.kind, logWhat(e), e.seconds_before, "e"])));
  const dev = deviceRows(i);
  if (dev.length) section("Device and build", null, table("", dev.map((r) => [{ cls: "k", kids: r.k }, { kids: r.v }])));
  if (i.duplicates?.length) {
    const ul = el("ul", "dups");
    for (const x of i.duplicates) { const li = el("li"), a = el("button", "linklike", `#${x.id} ${x.text}`); a.type = "button"; a.addEventListener("click", () => openLetter(x.id)); li.append(a); ul.append(li); }
    section("Duplicates folded in", i.duplicates.length, ul);
  }
  if (i.duplicate_of) {
    const a = el("button", "linklike", `#${i.duplicate_of}`); a.type = "button"; a.addEventListener("click", () => openLetter(i.duplicate_of));
    const p = el("p", "dupof"); p.append("Duplicate of ", a);
    section("Duplicate", null, p);
  }
  w.append(el("p", "foot", "The agent gets all of this in the brief. You rarely need to read it."));
  return w;
}

/** The Brief tab: the exact Markdown the agent receives; the owner's own headings are bold, the rest is plain text. */
function briefTab(i) {
  const text = brief(i), box = el("div", "brief"), bar = el("div", "bh"), pre = el("pre");
  bar.append(el("span", "cap", "Markdown · what the agent receives"), el("span", "spacer"), btn("Copy brief", { ic: "copy", click: () => copyText(text, "Brief copied") }));
  briefLines(text).forEach((l, n, all) => pre.append(l.head ? el("span", "h", l.text) : document.createTextNode(l.text), ...(n < all.length - 1 ? [document.createTextNode("\n")] : [])));
  box.append(bar, pre);
  return box;
}

/** What the agent wrote (progress, or what it changed and how it checked), kept apart from the owner's decision; used in the photo viewer. */
function agentNote(i) {
  const d = el("div", "agent-note");
  d.append(el("h4", "", "From the agent"), el("p", "", i.agent_note));
  return d;
}

/** The headline (when the first line reads like one) and the body; a list or one long paragraph is all body. Used in the photo viewer. */
function textBlock(i) {
  const { title, body } = splitTitle(i.text);
  return [...(title ? [el("h3", "l-title", title)] : []), ...(body ? [el("p", title ? "l-text" : "l-text strong", body)] : [])];
}

/** Context rows (page, device, build, received) for the photo viewer. */
function contextList(i, extra = []) {
  const dl = el("dl", "ctx");
  for (const r of [...contextRows(i), ...extra]) {
    const dd = el("dd");
    if (r.href && /^https?:\/\//i.test(r.href)) dd.append(Object.assign(el("a", "", r.v), { href: r.href, target: "_blank", rel: "noopener noreferrer", title: r.href }));
    else dd.textContent = r.v;
    if (r.title) dd.title = r.title;
    dl.append(el("dt", "", r.k), dd);
  }
  return dl;
}

function photoArea(i) {
  if (shown?.id !== i.id) shown = { id: i.id, idx: 0 };
  const paths = photosOf(i);
  const idx = Math.min(shown.idx, paths.length - 1);
  const box = el("div", "photo"), frame = el("div", "frame");
  const stage = el("button", "stage");
  stage.type = "button"; stage.title = "Open photo viewer (space)"; stage.setAttribute("aria-label", `Open photo ${idx + 1} of ${paths.length} in the viewer`);
  const slot = el("span", "ph", "Loading photo"); stage.append(slot);
  blobUrl(paths[idx]).then((u) => {
    if (!slot.isConnected) return;
    if (u === "") { slot.textContent = "This photo is gone: images are deleted after the mailbox's image retention"; return; }
    if (!u) { slot.className = "ph bad"; slot.textContent = "This photo could not be loaded"; return; }
    slot.replaceWith(Object.assign(el("img", "main-img"), { src: u, alt: `Photo ${idx + 1} of ${paths.length}` }));
  });
  stage.addEventListener("click", () => openViewer(idx));
  frame.append(stage);
  box.append(frame);
  if (paths.length > 1) {
    frame.append(el("span", "pc", `${idx + 1} / ${paths.length}`));
    const strip = el("div", "strip"); strip.setAttribute("role", "group"); strip.setAttribute("aria-label", "Photos");
    paths.forEach((p, n) => {
      const b = el("button", n === idx ? "on" : "");
      b.type = "button"; b.setAttribute("aria-label", `Show photo ${n + 1}`); b.setAttribute("aria-pressed", String(n === idx));
      blobUrl(p).then((u) => { if (u) b.append(Object.assign(el("img"), { src: u, alt: "" })); });
      b.addEventListener("click", () => { shown.idx = n; paintPane(); });
      strip.append(b);
    });
    box.append(strip);
  }
  return box;
}

/* ---------- thread: priority, labels, what happened, and the composer ---------- */

function moreButton() {
  const b = el("button", "icon ghost"); b.append(icon("dots"));
  b.title = "More"; b.setAttribute("aria-label", "More: back to unread, undo, delete"); b.dataset.align = "right";
  return menuButton(b, () => [
    { label: "Back to unread", key: "u", click: () => decide("unread") },
    { label: "Undo", key: "z", click: doUndo },
    { sep: true },
    { label: "Delete", key: "#", danger: true, click: () => deleteLetters([detail.id]) },
  ]);
}

function threadHead(i) {
  const head = el("div", "thh"), h = el("h3", "", "Thread with the agent");
  h.append(el("span", "spacer"), moreButton());
  const props = el("div", "props");
  const pr = el("button", "prop");
  pr.append(icon("flag"), "Priority ", el("b", "", i.priority == null ? "Not set" : priorityLabel(i.priority)), icon("down"));
  props.append(menuButton(pr, () => [
    ...PRIORITIES.map((p) => ({ label: p.label, on: i.priority === p.n, key: String(p.n + 1), click: () => setPriorityTo(p.n) })),
    { label: "Not set", on: i.priority == null, click: () => setPriorityTo(null) },
  ]));
  for (const l of i.labels || []) {
    const c = el("span", "lbl"); c.append(l);
    const x = el("button"); x.type = "button"; x.setAttribute("aria-label", `Remove label ${l}`); x.title = "Remove label"; x.append(icon("x"));
    x.addEventListener("click", () => act([i.id], { labels: i.labels.filter((y) => y !== l) }, { verb: `Label ${l} removed` }));
    c.append(x); props.append(c);
  }
  const addBtn = btn("Label", { cls: "addl", ic: "tag", key: "l", click: () => focusLabel() });
  const form = el("form", "lform"); form.hidden = true;
  const inp = el("input"); inp.id = "label-in"; inp.setAttribute("list", "labels-dl"); inp.maxLength = 40; inp.placeholder = "new-label"; inp.autocomplete = "off"; inp.setAttribute("aria-label", "New label");
  const dl = el("datalist"); dl.id = "labels-dl"; dl.append(...knownLabels(items).filter((l) => !(i.labels || []).includes(l)).map((l) => new Option(l)));
  const err = el("span", "error small"); err.setAttribute("role", "alert");
  form.append(inp, dl, err);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const l = normalizeLabel(inp.value), why = labelError(l, i.labels || []);
    if (why) { err.textContent = why; return; }
    act([i.id], { labels: [...(i.labels || []), l] }, { verb: `Label ${l} added` });
  });
  inp.addEventListener("input", () => { err.textContent = ""; });
  inp.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); form.hidden = true; addBtn.hidden = false; } });
  props.append(addBtn, form);
  head.append(h, props);
  return head;
}

function focusLabel() {
  const f = $("label-in")?.form; if (!f) return;
  f.hidden = false; f.previousElementSibling.hidden = true; $("label-in").focus();
}

function threadNode(x) {
  if (x.kind === "event") { const d = el("div", "tev"); d.append(icon(x.icon), el("span", "", x.text)); if (x.title) d.title = x.title; return d; }
  if (x.kind === "empty") { const d = el("div", "tnone"); d.append(el("b", "", x.title), x.text); return d; }
  const you = x.who === "you", m = el("div", `tmsg ${you ? "me" : "ai"}`), who = el("div", "who"), av = el("span", "av");
  av.append(icon(you ? "user" : "bot"));
  who.append(av, el("b", "", you ? "You" : "Agent"));
  if (x.label) who.append(el("span", "", x.label));
  who.append(el("span", "spacer"));
  if (x.time) who.append(Object.assign(el("span", "", x.time), { title: x.title }));
  m.append(who, el("p", "", x.text));
  if (x.foot) { const f = el("div", `foot${x.foot.ok ? " ok" : ""}`); f.append(icon(x.foot.icon), el("span", "", x.foot.text)); m.append(f); }
  return m;
}
function threadBody(i) {
  const scroll = el("div", "tscroll"), msgs = el("div", "msgs");
  scroll.id = "tscroll"; msgs.append(...threadItems(i).map(threadNode)); scroll.append(msgs);
  return scroll;
}
/** The messages alone, when only the events changed (the server's answer after a decision). */
function paintMsgs() {
  const i = detail, box = $("tscroll")?.firstElementChild; if (!i || !box) return;
  box.replaceChildren(...threadItems(i).map(threadNode));
}

function composer(i, text) {
  const comp = el("div", "comp");
  const closed = closedText(i);
  if (closed) {
    const row = el("div", "closed"), t = el("span", `txt${i.status === "done" ? " ok" : ""}`);
    t.append(icon(i.status === "done" ? "check" : i.status === "wont_fix" ? "ban" : "dup"), closed);
    row.append(t, btn("Reopen", { ic: "reopen", key: "u", title: "Back to unread", click: () => decide("unread") }), moreButton());
    comp.append(row);
    return comp;
  }
  const live = i.status === "ready" || i.status === "doing", confirmed = i.status === "ready" && !!i.facts_confirmed;
  const ta = el("textarea"); ta.id = "decision"; ta.dataset.id = i.id; ta.maxLength = 4000; ta.value = text;
  ta.setAttribute("aria-label", "Decision for the agent");
  ta.placeholder = i.status === "new" ? "What should the agent do? Add how you will know it is done." : "Change the decision, or add to it…";
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.stopPropagation(); ta.blur(); }
    else if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); ta.blur(); decide(e.ctrlKey || e.metaKey ? "readyFacts" : "ready"); }
  });
  ta.addEventListener("blur", saveDraft);
  const hint = el("p", "hint");
  hint.append(el("kbd", "", "Enter"), ` ${live ? "update" : "Ready"} · `, el("kbd", "", `${mac ? "⌘" : "Ctrl"} Enter`), " facts right · ", el("kbd", "", "⇧ Enter"), " line");
  const act2 = el("div", "act2");
  act2.append(
    btn("Won't fix", { ic: "ban", key: "w", click: () => decide("wont") }),
    btn("Duplicate…", { ic: "dup", key: "d", title: "Duplicate of another letter", click: () => decide("dup") }),
    i.status === "doing" ? btn("Done", { ic: "check", key: "e", click: () => decide("done") }) : btn("Skip", { ic: "skip", key: "s", title: "Keep for later and show the next letter", click: () => decide("skip") }),
    el("span", "spacer"), moreButton(),
  );
  const act = el("div", "act");
  act.append(
    btn(live ? "Update decision" : "Ready for agent", { cls: "primary", ic: "send", key: "r", title: "Ready for the agent. The facts in the letter are not confirmed: the agent writes [to confirm] in place of them", click: () => readyKey() }),
    btn("Facts right", { cls: `facts${confirmed ? " on" : ""}`, ic: "check", key: "f", title: "Ready for the agent. The phone numbers, addresses, prices, hours and links in the letter are right: the agent may use them as written", click: () => readyKey(true) }),
  );
  comp.append(ta, hint, act, act2);
  return comp;
}

function setPriority(n) {
  if (!detail) return;
  setPriorityTo(detail.priority === n ? null : n);
}
function setPriorityTo(n) {
  if (!detail) return;
  act([detail.id], { priority: n }, { verb: n == null ? "Priority cleared" : `Priority set to ${priorityLabel(n).toLowerCase()}` });
}

/** One decision on the open letter; decisions advance to the next letter, modifiers (priority, labels) do not. */
function decide(kind) {
  const i = detail; if (!i) return;
  const box = $("decision")?.dataset.id === String(i.id) ? $("decision") : null;
  // An empty box sends no text and keeps the decision the letter has; a new text replaces it.
  const text = box ? box.value.trim() : "";
  const n = text && text !== (i.note || "") ? { note: text } : {};
  const sends = ["ready", "readyFacts", "wont", "done"].includes(kind) && text ? { id: i.id, text: box.value } : null;
  if (sends) { box.value = ""; drafts.delete(i.id); keepDrafts(); }
  if (kind === "ready" || kind === "readyFacts") {
    const facts = kind === "readyFacts";
    act([i.id], { status: "ready", ...(facts ? { facts_confirmed: true } : {}), ...n }, { verb: `#${i.id} is ready for the agent${facts ? ", facts confirmed" : ""}`, advance: true, counts: true, draft: sends });
  }
  else if (kind === "wont") act([i.id], { status: "wont_fix", ...n }, { verb: `#${i.id} marked won't fix`, advance: true, counts: true, draft: sends });
  else if (kind === "done") act([i.id], { status: "done", ...n }, { verb: `#${i.id} marked done`, advance: true, counts: true, draft: sends });
  else if (kind === "unread") act([i.id], { status: "new" }, { verb: `#${i.id} back to unread` });
  else if (kind === "dup") pickDuplicate([i.id]);
  else if (kind === "skip") skip();
}

function skip() {
  const id = S.letter, next = nextAfter(orderedIds(), id, true);
  if (next == null) { toast("This is the last letter."); return; }
  openLetter(next);
}

/** `r`: with an empty decision, ask for it first (one decision per letter, never Ready without a word to the agent by accident). A closed letter has no box: r reopens it. */
let asked = 0;
function readyKey(facts = false) {
  const i = detail; if (!i) return;
  const box = $("decision");
  if (!box) { decide("unread"); return; }
  if (!box.value.trim() && !i.note && asked !== i.id) { asked = i.id; box.focus(); return; }
  decide(facts ? "readyFacts" : "ready");
}

/* ---------- duplicate picker ---------- */

let dupFor = [], dupHits = [], dupSel = 0, dupSeq = 0, dupTimer = 0;
function pickDuplicate(ids) {
  if (ids.some((id) => find(id)?.duplicates?.length)) { toast("Other letters are duplicates of this one, so it must stay the original."); return; }
  const projs = new Set(ids.map((id) => find(id)?.project));
  if (projs.size !== 1) { toast("Select letters from one mailbox to mark duplicates."); return; }
  dupFor = ids;
  const d = $("dupdlg"); $("dup-q").value = ""; dupHits = []; dupSel = 0;
  d.showModal(); $("dup-q").focus(); searchDup();
}
async function searchDup() {
  const seq = ++dupSeq, q = $("dup-q").value.trim();
  const project = find(dupFor[0])?.project;
  $("dup-msg").textContent = "Searching...";
  try {
    const id = searchId(q);
    const [list, byId] = await Promise.all([
      getJson(`/api/feedback?${listQuery({ project, q: id ? "" : q, status: "new,ready,doing,done,wont_fix", limit: 8, sort: "new" })}`),
      id ? getJson(`/api/feedback/${id}`).catch(() => null) : null,
    ]);
    if (seq !== dupSeq) return;
    const hits = [...(byId && byId.project === project ? [byId] : []), ...list.items].filter((x, n, a) => !dupFor.includes(x.id) && x.status !== "duplicate" && a.findIndex((y) => y.id === x.id) === n);
    dupHits = hits.slice(0, 8); dupSel = 0;
    $("dup-msg").textContent = dupHits.length ? "" : q ? "No letter found. Search by words from its text, or by #id." : "No other letters in this mailbox.";
    paintDup();
  } catch (e) { if (!(e instanceof AuthError) && seq === dupSeq) $("dup-msg").textContent = `Could not search (${e.message}).`; }
}
function paintDup() {
  $("dup-list").replaceChildren(...dupHits.map((h, n) => {
    const li = el("li", n === dupSel ? "sel" : ""); li.setAttribute("role", "option"); li.setAttribute("aria-selected", String(n === dupSel)); li.id = `dup-${h.id}`;
    li.append(el("span", "did", `#${h.id}`), el("span", "dtx", firstLine(h.text) || "(no text)"), pill(h.status));
    li.addEventListener("click", () => chooseDup(h.id));
    return li;
  }));
  const s = dupHits[dupSel]; if (s) $("dup-q").setAttribute("aria-activedescendant", `dup-${s.id}`);
  $("dup-list").children[dupSel]?.scrollIntoView({ block: "nearest" });
}
function chooseDup(target) {
  $("dup-q").blur(); $("dupdlg").close();
  const ids = dupFor, adv = ids.length === 1;
  act(ids, { duplicate_of: target }, { verb: `${ids.length === 1 ? `#${ids[0]}` : `${ids.length} letters`} marked duplicate of #${target}`, advance: adv, counts: adv });
}
$("dup-q").addEventListener("input", () => { clearTimeout(dupTimer); dupTimer = setTimeout(searchDup, 200); });
$("dup-q").addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (dupHits.length) { dupSel = (dupSel + (e.key === "ArrowDown" ? 1 : -1) + dupHits.length) % dupHits.length; paintDup(); } }
  else if (e.key === "Enter") { e.preventDefault(); if (dupHits[dupSel]) chooseDup(dupHits[dupSel].id); }
});
$("dup-cancel").addEventListener("click", () => $("dupdlg").close());

/* ---------- triage mode ---------- */

function setMode() {
  document.body.classList.toggle("triage", S.triage);
  $("tbar").hidden = !S.triage;
  $("triage-btn").hidden = S.triage;
}

function listTotal() {
  const plain = !S.screen && !S.label && !S.source && !S.priority && !S.build && !S.q;
  return plain ? Math.max(items.length, viewCount(S.status, counts.status)) : items.length;
}

/** Start from the oldest unread; on a reload from the URL keep what the URL says. */
function startTriage(keep = false) {
  if (!keep && (S.status !== "new" || S.sort !== "old")) {
    S = { ...S, status: "new", sort: "old", letter: 0, triage: true };
    tri = { total: 0, done: 0, pending: true };
    picked.clear(); setMode(); commit(); renderFilters(); loadList(); syncChrome();
    return;
  }
  S.triage = true;
  tri = { total: listTotal(), done: 0 };
  setMode();
  const first = S.letter && find(S.letter) ? S.letter : orderedIds()[0];
  if (first == null) { exitTriage(); toast("Nothing to triage in this view."); return; }
  S.letter = first; commit(); showLetter(); syncChrome();
}
function exitTriage() {
  S.triage = false; setMode(); commit(); syncChrome();
  if (mobile()) closeLetter();
}
function paintTriage() {
  if (!S.triage) return;
  const p = progress(tri.done, Math.max(tri.total, tri.done));
  $("tprog").style.width = `${p.pct}%`;
  $("tbar").querySelector(".prog").setAttribute("aria-valuenow", String(p.pct));
  $("tsum").textContent = items.length ? `${p.done} decided, ${p.left} left` : `${p.done} decided, all clear`;
  if (!items.length && !$("list-msg").textContent) $("list-msg").textContent = "";
  if (!items.length) {
    const d = el("div", "empty done");
    d.append(icon("check"), el("strong", "", "Triage finished."), el("span", "", `${p.done} letter${p.done === 1 ? "" : "s"} decided this session. Letters set to Ready are waiting for the agent.`));
    d.append(btn("Leave triage", { cls: "primary", click: exitTriage }));
    setPane(d); $("shell").classList.add("open");
  }
}

function syncChrome() {
  $("sort").firstElementChild.textContent = SORTS.find((o) => o.key === S.sort)?.label || "";
  if (document.activeElement !== $("q") && $("q").value.trim() !== S.q) $("q").value = S.q;
  paintTriage(); markCurrent();
}

/* ---------- photo viewer ---------- */

const V = { i: null, idx: 0, nw: 1, nh: 1, view: { s: 1, x: 0, y: 0 }, fit: true, drag: null, panel: true };
const stageSize = () => { const r = $("vstage").getBoundingClientRect(); return [r.width, r.height]; };

function openViewer(idx = 0) {
  const i = detail; if (!i?.attachment_count) return;
  V.i = i; $("viewer").showModal(); V.panel = innerWidth >= 900 || V.panel && innerWidth >= 700;
  paintSide(); showPhoto(idx);
  $("vmain").focus({ preventScroll: true });
}
async function showPhoto(n) {
  const paths = photosOf(V.i); V.idx = stepId(paths.map((_, k) => k), n, 0);
  $("v-prev").disabled = V.idx === 0; $("v-next").disabled = V.idx === paths.length - 1;
  $("v-prev").hidden = $("v-next").hidden = paths.length < 2;
  $("v-count").textContent = `${V.idx + 1} / ${paths.length}`; $("v-count").hidden = paths.length < 2;
  const img = $("vimg"); img.style.visibility = "hidden"; $("v-msg").hidden = true;
  const u = await blobUrl(paths[V.idx]);
  if (!$("viewer").open) return;
  img.onload = () => { V.nw = img.naturalWidth || 1; V.nh = img.naturalHeight || 1; img.style.width = `${V.nw}px`; img.style.height = `${V.nh}px`; img.style.margin = `${-V.nh / 2}px 0 0 ${-V.nw / 2}px`; fitView(); img.style.visibility = "visible"; };
  img.alt = `Photo ${V.idx + 1} of ${paths.length}`; img.src = u || "";
  if (!u) { $("v-zoom").textContent = "–"; $("v-msg").textContent = u === "" ? "This photo is gone: images are deleted after the mailbox's image retention." : "Could not load this photo. Check your connection, then try again."; $("v-msg").hidden = false; }
}
const minScale = () => { const [w, h] = stageSize(); return fitScale(w, h, V.nw, V.nh); };
function paintView() {
  const [w, h] = stageSize();
  V.view = clampView(V.view, w, h, V.nw, V.nh);
  $("vimg").style.transform = `translate(${V.view.x}px, ${V.view.y}px) scale(${V.view.s})`;
  $("v-zoom").textContent = $("v-msg").hidden ? `${Math.round(V.view.s * 100)}%` : "–";
  $("v-fit").setAttribute("aria-pressed", String(V.fit));
  $("vstage").classList.toggle("can-pan", V.view.s > minScale() + 0.001);
}
function fitView() { V.fit = true; V.view = { s: minScale(), x: 0, y: 0 }; paintView(); }
function zoomBy(f, cx = 0, cy = 0) { V.fit = false; V.view = zoomAt(V.view, f, cx, cy, minScale()); if (V.view.s <= minScale() + 0.001) V.fit = true; paintView(); }
function actual(cx = 0, cy = 0) { V.fit = false; V.view = zoomAt(V.view, 1 / V.view.s, cx, cy, Math.min(1, minScale())); paintView(); }
function paintSide() {
  const i = V.i, side = $("v-side");
  $("viewer").classList.toggle("no-side", !V.panel);
  $("v-info").setAttribute("aria-pressed", String(V.panel));
  const dl = contextList(i, [{ k: "Status", v: STATUS_LABEL[i.status] }, ...(i.priority == null ? [] : [{ k: "Priority", v: priorityLabel(i.priority) }])]);
  side.replaceChildren(el("h2", "", `#${i.id} · ${boxName(i.project)}`), ...textBlock(i), dl, ...(i.note ? [el("h3", "", "Decision for the agent"), el("p", "", i.note)] : []), ...(i.agent_note ? [agentNote(i)] : []));
}
const rel = (e) => { const r = $("vstage").getBoundingClientRect(); return [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2]; };
$("vstage").addEventListener("wheel", (e) => { e.preventDefault(); const [x, y] = rel(e); zoomBy(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)), x, y); }, { passive: false });
$("vstage").addEventListener("pointerdown", (e) => { if (e.button) return; V.drag = { x: e.clientX, y: e.clientY, vx: V.view.x, vy: V.view.y, moved: false }; $("vstage").setPointerCapture(e.pointerId); $("vstage").classList.add("drag"); });
$("vstage").addEventListener("pointermove", (e) => { const d = V.drag; if (!d) return; d.moved = true; V.view = { ...V.view, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y }; paintView(); });
const endDrag = () => { V.drag = null; $("vstage").classList.remove("drag"); };
$("vstage").addEventListener("pointerup", endDrag); $("vstage").addEventListener("pointercancel", endDrag);
$("vstage").addEventListener("dblclick", (e) => { const [x, y] = rel(e); if (V.view.s > minScale() + 0.001) fitView(); else actual(x, y); });
$("v-fit").addEventListener("click", fitView); $("v-100").addEventListener("click", () => actual());
$("v-in").addEventListener("click", () => zoomBy(1.25)); $("v-out").addEventListener("click", () => zoomBy(0.8));
$("v-prev").addEventListener("click", () => showPhoto(V.idx - 1)); $("v-next").addEventListener("click", () => showPhoto(V.idx + 1));
$("v-info").addEventListener("click", () => { V.panel = !V.panel; paintSide(); requestAnimationFrame(() => (V.fit ? fitView() : paintView())); });
$("v-close").addEventListener("click", () => $("viewer").close());
$("viewer").addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key;
  if (k === "+" || k === "=") zoomBy(1.25); else if (k === "-" || k === "_") zoomBy(0.8);
  else if (k === "0") fitView(); else if (k === "1") actual();
  else if (k === "ArrowLeft") showPhoto(V.idx - 1); else if (k === "ArrowRight") showPhoto(V.idx + 1);
  else if (k === "i") $("v-info").click();
  else return;
  e.preventDefault();
});
$("viewer").addEventListener("close", () => { shown = shown && { ...shown, idx: V.idx }; if (V.i && detail?.id === V.i.id) paintLetter(); });
addEventListener("resize", () => { if ($("viewer").open) { V.fit ? fitView() : paintView(); } });

/* ---------- new letter ---------- */

const np = { files: [], thumb: null, limits: { max_attachments: 8, max_text: 4000 } };

function newLetter() {
  const d = $("newdlg");
  $("new-form").reset(); np.files.forEach((f) => URL.revokeObjectURL(f.url)); np.files = []; np.thumb = null;
  $("n-project").replaceChildren(...projects.map((p) => new Option(p.name, p.slug)));
  $("n-project").value = S.project || projects[0]?.slug || "";
  $("n-platform").replaceChildren(new Option("Not set", ""), ...PLATFORMS.map((p) => new Option(p, p)));
  setKind("bug"); paintPreviews(); $("n-error").hidden = true; $("n-note").textContent = "";
  d.showModal(); $("n-text").focus();
  api("/api/limits").then((r) => r.json()).then((l) => { np.limits = { ...np.limits, ...l }; $("n-text").maxLength = l.max_text; }).catch(() => {});
}
function setKind(k) {
  np.kind = k;
  $("n-kind").replaceChildren(...KINDS.map((x) => { const b = el("button", "", KIND_LABEL[x]); b.type = "button"; b.setAttribute("role", "radio"); b.setAttribute("aria-checked", String(x === k)); b.addEventListener("click", () => setKind(x)); return b; }));
}
function paintPreviews() {
  $("n-previews").replaceChildren(...np.files.map((f, n) => {
    const li = el("li"); const im = Object.assign(el("img"), { src: f.url, alt: `Photo ${n + 1}` });
    const x = el("button"); x.type = "button"; x.setAttribute("aria-label", `Remove photo ${n + 1}`); x.append(icon("x"));
    x.addEventListener("click", () => { URL.revokeObjectURL(f.url); np.files.splice(n, 1); np.thumb = null; paintPreviews(); });
    li.append(im, x, el("span", "sz", `${f.w}x${f.h}, ${Math.round(f.blob.size / 1024)} KB`));
    return li;
  }));
  const left = np.limits.max_attachments - np.files.length;
  $("n-note").textContent = np.files.length ? `${np.files.length} photo${np.files.length === 1 ? "" : "s"}, resized to 1600 px. ${left} more allowed.` : "";
}
async function toJpeg(file, max, q) {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const { w, h } = resizeDims(bmp.width, bmp.height, max);
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, w, h); g.drawImage(bmp, 0, 0, w, h); bmp.close?.();
  const blob = await new Promise((res) => c.toBlob(res, "image/jpeg", q));
  if (!blob) throw new Error("encode failed");
  return { blob, w, h };
}
async function addFiles(files) {
  const imgs = [...files].filter((f) => f.type.startsWith("image/"));
  if (!imgs.length) return;
  const room = np.limits.max_attachments - np.files.length;
  const err = $("n-error"); err.hidden = true;
  for (const f of imgs.slice(0, Math.max(0, room))) {
    try { const r = await toJpeg(f, 1600, 0.7); np.files.push({ ...r, url: URL.createObjectURL(r.blob), src: f }); }
    catch { err.textContent = `Could not read ${f.name || "that image"}. Try a PNG or JPEG.`; err.hidden = false; }
  }
  if (imgs.length > room) { err.textContent = `Only ${np.limits.max_attachments} photos per letter; the rest were skipped.`; err.hidden = false; }
  np.thumb = null; paintPreviews();
}
$("newdlg").addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (!files.some((f) => f.type.startsWith("image/"))) return;
  if (!e.clipboardData.getData("text/plain")) e.preventDefault();
  addFiles(files);
});
const drop = $("n-drop");
drop.addEventListener("click", () => $("n-file").click());
drop.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("n-file").click(); } });
$("n-file").addEventListener("change", (e) => { addFiles(e.target.files); e.target.value = ""; });
for (const ev of ["dragenter", "dragover"]) $("newdlg").addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); });
for (const ev of ["dragleave", "drop"]) $("newdlg").addEventListener(ev, (e) => { if (ev === "drop" || e.target === $("newdlg")) drop.classList.remove("over"); });
$("newdlg").addEventListener("drop", (e) => { e.preventDefault(); addFiles(e.dataTransfer.files); });
$("n-cancel").addEventListener("click", () => $("newdlg").close());
$("newdlg").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); $("new-form").requestSubmit(); } });
$("new-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = $("n-error"), text = $("n-text").value.trim(), project = $("n-project").value;
  if (!text) { err.textContent = "Write what happened first."; err.hidden = false; $("n-text").focus(); return; }
  if (!project) { err.textContent = "Pick a mailbox."; err.hidden = false; return; }
  const save = $("n-save"); save.disabled = true; err.hidden = true;
  try {
    const meta = { project, kind: np.kind, text, source: "web" };
    for (const [k, id] of [["screen", "n-screen"], ["build", "n-build"], ["platform", "n-platform"], ["device", "n-device"]]) if ($(id).value.trim()) meta[k] = $(id).value.trim();
    const form = new FormData();
    form.append("meta", JSON.stringify(meta));
    np.files.forEach((f, n) => form.append("photo", f.blob, `photo-${n + 1}.jpg`));
    if (np.files.length) { const t = await toJpeg(np.files[0].blob, 320, 0.6); form.append("thumb", t.blob, "thumb.jpg"); }
    const { id } = await (await api("/api/feedback", { method: "POST", body: form })).json();
    $("newdlg").close();
    toast(`Letter #${id} added.`);
    const switchTo = project !== S.project && S.project ? project : S.project;
    S = { ...S, project: switchTo, status: "open", kind: "", priority: "", label: "", source: "", screen: "", build: "", q: "", letter: 0 };
    $("q").value = ""; await Promise.all([loadProjects(), loadList()]);
    if (!items.some((i) => i.id === id)) items.unshift(...[await getJson(`/api/feedback/${id}`)]);
    renderList(); openLetter(id);
  } catch (x) {
    if (!(x instanceof AuthError)) { err.textContent = `Could not add the letter (${x.message}). Your text and photos are still here, try again.`; err.hidden = false; }
  } finally { save.disabled = false; }
});

/* ---------- theme ---------- */

const dark = () => ($("theme").dataset.mode || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")) === "dark";
function paintTheme() {
  $("theme").dataset.mode = document.documentElement.dataset.theme || "";
  const d = dark();
  $("theme").querySelector("use").setAttribute("href", d ? "#i-sun" : "#i-moon");
  $("theme").setAttribute("aria-label", d ? "Switch to light theme" : "Switch to dark theme");
}
$("theme").addEventListener("click", () => {
  const next = dark() ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("postbox_theme", next); } catch {}
  paintTheme();
});
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", paintTheme);

/* ---------- keyboard ---------- */

let pendingG = false, gTimer = 0;
function move(dir) {
  const next = stepId(orderedIds(), S.letter, dir);
  if (next == null) return;
  if (S.letter === next) return;
  openLetter(next);
}

document.addEventListener("keydown", (e) => {
  if ($("app").hidden || e.metaKey || e.ctrlKey || e.altKey) return;
  if (menu || document.querySelector("dialog[open]")) return; // a menu or a dialog owns its keys; Esc closes it
  const t = e.target;
  if (sv) { if (e.key === "Escape") { if (typing(t)) t.blur(); else closeSettings(); } return; } // the Settings view has no list shortcuts
  if (e.key === "Escape") {
    if (typing(t)) { t.blur(); return; }
    if (S.triage) exitTriage();
    else if (S.letter) closeLetter();
    else if (picked.size) { picked.clear(); renderList(); }
    return;
  }
  if (typing(t)) return;
  const r = shortcutAction(e.key, pendingG);
  pendingG = r.pendingG; clearTimeout(gTimer);
  if (pendingG) gTimer = setTimeout(() => { pendingG = false; }, 1500);
  const a = r.action;
  if (!a) return;
  if ((a === "open" || a === "viewer") && /^(BUTTON|A|INPUT)$/.test(t.tagName)) return; // a focused control keeps its own Enter and Space
  e.preventDefault();
  const has = !!detail && !!S.letter;
  if (a === "next") move(1);
  else if (a === "prev") move(-1);
  else if (a === "open") { const id = S.letter || orderedIds()[0]; if (id) openLetter(id); }
  else if (a === "search") $("q").focus();
  else if (a === "help") $("keys").showModal();
  else if (a === "allMail") setFilter({ project: "" });
  else if (a === "settings") chooseSettings();
  else if (a === "new") newLetter();
  else if (a === "triage") (S.triage ? exitTriage() : startTriage());
  else if (a === "undo") doUndo();
  else if (a === "select") { const id = S.letter || orderedIds()[0]; if (id) pick(id, false); }
  else if (a === "viewer") { if (has && detail.attachment_count) openViewer(shown?.id === detail.id ? shown.idx : 0); }
  else if (a === "delete") { if (picked.size) deleteLetters(bulkItems().map((i) => i.id)); else if (has) deleteLetters([detail.id]); }
  else if (!has) return;
  else if (a === "ready") readyKey();
  else if (a === "readyFacts") readyKey(true);
  else if (a === "wont") decide("wont");
  else if (a === "dup") decide("dup");
  else if (a === "done") decide("done");
  else if (a === "skip") decide("skip");
  else if (a === "unread") decide("unread");
  else if (a === "label") focusLabel();
  else if (a.startsWith("priority:")) setPriority(Number(a.slice(9)));
});

/* ---------- mailbox settings: edited as a draft, saved as the whole document (docs/settings.md) ---------- */

let sv = null; // the open Settings view: {slug, base, draft, tab, error, busy}; null when it is closed. `base` is the saved document, `draft` the copy that is edited.
let svSeq = 0;
const svTitle = () => `Settings · ${boxName(sv.slug)}`;
const settingsEntries = () => projects.map((p) => ({ label: p.name, click: () => openSettings(p.slug) }));

/** The sliders button and `g s`: the mailbox that is selected, the only one there is, or a menu to choose. */
function chooseSettings() {
  const slug = S.project || (projects.length === 1 ? projects[0].slug : "");
  if (slug) openSettings(slug);
  else if (projects.length) openMenu($("settings-btn"), [{ h: "Mailbox settings" }, ...settingsEntries()]);
  else toast(knownProjects ? "No mailbox yet. Add one with postbox project add." : "The mailboxes are still loading.");
}

function openSettings(slug, push = true) {
  if (sv?.slug === slug) return;
  if (sv && !leaveSettings()) { if (!push) history.pushState({ settings: true }, "", settingsHash(sv.slug)); return; } // Back or Forward left the view: put its entry back
  if (S.triage) exitTriage();
  saveDraft(); closeMenu();
  if (push) history.pushState({ settings: true }, "", settingsHash(slug));
  sv = { slug, base: null, draft: null, tab: "form", error: null, busy: false };
  document.body.classList.add("settings"); $("settings").hidden = false;
  $("sv-title").textContent = svTitle(); $("sv-title").focus({ preventScroll: true });
  $("sv-tabs").replaceChildren();
  paintSvBar(); loadSettings();
}

async function loadSettings() {
  const mine = sv;
  const sk = el("div", "skeleton-detail"); sk.setAttribute("aria-busy", "true"); sk.append(el("i"), el("i"), el("i"));
  $("sv-body").replaceChildren(sk);
  try {
    const doc = await getJson(`/api/projects/${encodeURIComponent(mine.slug)}/settings`);
    if (sv !== mine) return;
    mine.base = settingsToDraft(doc); mine.draft = structuredClone(mine.base);
    paintSettings();
  } catch (e) {
    if (e instanceof AuthError || sv !== mine) return;
    const gone = e.message.startsWith("404"), m = el("div", "empty");
    m.append(el("strong", "", gone ? "This mailbox does not exist." : "Could not load the settings."), el("span", "", gone ? "It may have been removed. Go back and pick another." : `${why(e)}. Check your connection, then try again.`));
    if (!gone) { const b = el("button", "", "Try again"); b.type = "button"; b.addEventListener("click", loadSettings); m.append(b); }
    $("sv-body").replaceChildren(m);
  }
}

function hideSettings() {
  if (!sv) return;
  const had = $("settings").contains(document.activeElement);
  sv = null;
  document.body.classList.remove("settings"); $("settings").hidden = true;
  if (had) $("settings-btn").focus();
}
/** Leaves the view. False when the person keeps the changes that are not saved. */
function leaveSettings() {
  if (!sv) return true;
  if (sv.base && settingsChanged(sv.draft, sv.base) && !confirm("Discard the changes that are not saved?")) return false;
  hideSettings();
  return true;
}
function closeSettings() {
  if (!leaveSettings()) return;
  if (history.state?.settings) history.back(); // the entry that openSettings pushed
  else history.replaceState(null, "", location.pathname + location.search + encodeHash(S));
}
addEventListener("beforeunload", (e) => { if (sv?.base && settingsChanged(sv.draft, sv.base)) e.preventDefault(); });

function paintSettings(top = false) { paintSvTabs(); paintSvBody(top); paintSvBar(); }

function paintSvTabs() {
  const keys = SETTINGS_TABS.map((t) => t.key);
  $("sv-tabs").replaceChildren(...SETTINGS_TABS.map((t) => {
    const b = el("button", "", t.label), bad = sv.error?.tab === t.key;
    b.type = "button"; b.id = `sv-tab-${t.key}`; b.setAttribute("role", "tab"); b.setAttribute("aria-selected", String(sv.tab === t.key)); b.setAttribute("aria-controls", "sv-body"); b.tabIndex = sv.tab === t.key ? 0 : -1;
    if (bad) { b.append(el("span", "n err", "!")); b.setAttribute("aria-label", `${t.label}, has a problem`); }
    b.addEventListener("click", () => setSvTab(t.key));
    b.addEventListener("keydown", (e) => {
      const i = keys.indexOf(t.key), to = { ArrowRight: (i + 1) % keys.length, ArrowLeft: (i + keys.length - 1) % keys.length, Home: 0, End: keys.length - 1 }[e.key];
      if (to !== undefined) { e.preventDefault(); setSvTab(keys[to]); }
    });
    return b;
  }));
}
function setSvTab(k) { sv.tab = k; paintSvTabs(); paintSvBody(true); paintSvBar(); $(`sv-tab-${k}`).focus(); }

const SV_TABS = { form: formTab, access: accessTab, privacy: privacyTab, diagnostics: diagnosticsTab, notify: notifyTab, widget: widgetTab };
function paintSvBody(top = false, focusError = false) {
  const wrap = el("div", "swrap");
  wrap.append(...SV_TABS[sv.tab]());
  $("sv-body").replaceChildren(wrap);
  $("sv-body").setAttribute("aria-labelledby", `sv-tab-${sv.tab}`);
  if (top) $("sv-body").scrollTop = 0;
  placeSvError(focusError);
}
/** Draws the tab again after its shape changed (a field added, moved or removed), with the scroll kept; `then` runs on the new nodes. */
function redraw(then) {
  const y = $("sv-body").scrollTop;
  paintSvBody(); $("sv-body").scrollTop = y; paintSvBar();
  then?.();
}

function paintSvBar() {
  if (!sv) return;
  const dirty = !!sv.base && settingsChanged(sv.draft, sv.base), e = sv.error;
  $("sv-status").className = `st small${e ? " error" : dirty ? " dirty" : ""}`;
  const away = e?.hosted && e.tab && e.tab !== sv.tab ? SETTINGS_TABS.find((t) => t.key === e.tab)?.label : "";
  $("sv-status").textContent = sv.busy ? "Saving…" : e ? (away ? `Not saved. Fix the marked field in ${away}.` : e.hosted ? "Not saved. Fix the marked field." : `Not saved. ${e.message}`) : dirty ? "Changes not saved" : "";
  $("sv-save").disabled = !dirty || sv.busy; $("sv-discard").disabled = !dirty || sv.busy;
}

/* The server answers "path: reason". The control that the path names shows it; else the nearest card or section around it; else the bar at the bottom. */
function showSvError(message) {
  const { path, reason } = settingsError(message), tab = errorTab(path);
  sv.error = { path, reason, tab, hosted: false, message: path ? `${path}: ${reason}` : reason };
  if (tab) sv.tab = tab;
  paintSvTabs(); paintSvBody(true, true); paintSvBar();
}
function placeSvError(focus) {
  $("sv-err")?.remove();
  const er = sv.error;
  if (!er?.path) return;
  const nodes = [...$("sv-body").querySelectorAll("[data-path]")];
  const host = pathChain(er.path).map((p) => nodes.find((n) => n.dataset.path === p)).find(Boolean);
  if (!er.tab || er.tab === sv.tab) er.hosted = !!host;
  if (!host) return;
  const p = el("p", "error small", host.dataset.path === er.path && host.dataset.label ? `${host.dataset.label} ${er.reason}.` : er.message);
  p.id = "sv-err"; p.setAttribute("role", "alert");
  host.append(p);
  for (const c of host.querySelectorAll("input,select,textarea")) c.setAttribute("aria-invalid", "true");
  if (focus) host.querySelector("input,select,textarea,button")?.focus();
}
/** A change inside the field that shows the error takes the error away. */
function clearSvErrorAt(target) {
  const err = $("sv-err");
  if (!sv?.error || !err) return;
  for (let w = target.closest?.("[data-path]"); w; w = w.parentElement?.closest("[data-path]")) {
    if (!w.contains(err)) continue;
    err.remove(); $("sv-body").querySelectorAll("[aria-invalid]").forEach((n) => n.removeAttribute("aria-invalid"));
    sv.error = null; paintSvTabs();
    return;
  }
}
for (const ev of ["input", "change"]) $("sv-body").addEventListener(ev, (e) => { clearSvErrorAt(e.target); paintSvBar(); });

async function saveSettings() {
  const mine = sv;
  if (!mine?.base || mine.busy || !settingsChanged(mine.draft, mine.base)) return;
  const dup = duplicateString(mine.draft.widget.strings);
  if (dup) { showSvError(`widget.strings.${dup}: is used twice`); return; }
  mine.busy = true; paintSvBar();
  try {
    const doc = await send("PUT", `/api/projects/${encodeURIComponent(mine.slug)}/settings`, draftToDocument(mine.draft));
    mine.base = settingsToDraft(doc); mine.draft = structuredClone(mine.base); mine.error = null; // the answer holds no secret: a field is { set }
    toast("Settings saved.");
    if (sv === mine) paintSettings();
  } catch (e) {
    if (e instanceof AuthError) return;
    if (sv === mine) showSvError(why(e)); else toast(`Could not save the settings: ${why(e)}.`);
  } finally { mine.busy = false; paintSvBar(); }
}
$("settings").addEventListener("submit", (e) => { e.preventDefault(); saveSettings(); });
$("settings").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); saveSettings(); } });
$("sv-back").addEventListener("click", closeSettings);
$("sv-discard").addEventListener("click", () => { sv.draft = structuredClone(sv.base); sv.error = null; paintSettings(); toast("Changes discarded."); });

/* --- controls: each one edits the draft in place, and the bar then shows whether the draft differs from the saved document --- */

/** A label, a control and a hint. `path` is what the server says in an error about it, so the error can show here. */
function ctlBox(label, control, { path = "", hint = "" } = {}) {
  const box = el("div", "fld"), lab = el("label", "", label);
  control.id = `svc-${++svSeq}`; lab.htmlFor = control.id;
  if (path) { box.dataset.path = path; box.dataset.label = label; }
  box.append(lab, control);
  if (hint) { const h = el("span", "small muted tip", hint); h.id = `${control.id}-h`; control.setAttribute("aria-describedby", h.id); box.append(h); }
  return box;
}
function textCtl(obj, key, { max = 0, area = false, ph = "", spell = false, onInput } = {}) {
  const c = el(area ? "textarea" : "input");
  if (!area) c.type = "text";
  if (max) c.maxLength = max;
  c.placeholder = ph; c.autocomplete = "off"; c.spellcheck = spell; c.value = obj[key] ?? "";
  c.addEventListener("input", () => { obj[key] = c.value; onInput?.(c.value); });
  return c;
}
function linesCtl(obj, key, ph = "") {
  const c = el("textarea");
  c.rows = 4; c.placeholder = ph; c.autocomplete = "off"; c.spellcheck = false; c.value = joinLines(obj[key]);
  c.addEventListener("input", () => { obj[key] = splitLines(c.value); });
  return c;
}
function countCtl(obj, key, nullable = false, ph = "") {
  const c = el("input");
  c.type = "text"; c.inputMode = "numeric"; c.autocomplete = "off"; c.className = "count-in"; c.placeholder = ph; c.value = obj[key] ?? "";
  c.addEventListener("input", () => { obj[key] = countValue(c.value, nullable); });
  return c;
}
/** A select over [value, label] pairs. `none` adds a first choice that stands for null. */
function pickCtl(obj, key, options, { none = "", onChange } = {}) {
  const c = el("select");
  if (none) c.append(new Option(none, ""));
  c.append(...options.map(([v, l]) => new Option(l, v)));
  c.value = obj[key] ?? "";
  c.addEventListener("change", () => { obj[key] = c.value === "" ? null : c.value; onChange?.(); });
  return c;
}
function checkCtl(obj, key, text, name = "") {
  const lab = el("label", "chk"), c = el("input");
  c.type = "checkbox"; c.checked = !!obj[key];
  if (name) c.setAttribute("aria-label", name);
  c.addEventListener("change", () => { obj[key] = c.checked; });
  lab.append(c, text);
  return lab;
}
function checkBox(text, obj, key, { path = "", hint = "" } = {}) {
  const box = el("div", "fld");
  box.append(checkCtl(obj, key, text));
  if (path) { box.dataset.path = path; box.dataset.label = text; }
  if (hint) box.append(el("span", "small muted tip", hint));
  return box;
}
const svIconBtn = (ic, label, click, cls = "ghost") => {
  const b = el("button", `icon ${cls}`);
  b.type = "button"; b.title = label; b.setAttribute("aria-label", label); b.append(icon(ic)); b.addEventListener("click", click);
  return b;
};
const svCard = (title, hint, ...kids) => {
  const c = el("section", "card");
  if (title) { const h = el("div", "chd"); h.append(el("h3", "", title)); if (hint) h.append(el("p", "small muted", hint)); c.append(h); }
  c.append(...kids);
  return c;
};
const focusPath = (path) => [...$("sv-body").querySelectorAll("[data-path]")].find((n) => n.dataset.path === path)?.querySelector("input,select,textarea,button")?.focus();

/** A secret: its state with Replace and Clear, or a box for a new value. A value that is saved never comes back into the page: `was` holds only { set }. */
function secretCtl(label, obj, key, was, path, hint = "") {
  const box = el("div", "fld"), row = el("div", "secv"), lab = el("span", "", label);
  box.dataset.path = path; box.dataset.label = label;
  row.setAttribute("role", "group"); row.setAttribute("aria-label", label);
  let replacing = false;
  const act = (name, text, click, cls = "") => { const b = btn(text, { cls, click }); b.dataset.a = name; return b; };
  const paint = (focus) => {
    const s = secretState(obj[key], was, replacing);
    // The box for a new value says itself that nothing is set; a pill above it would push it out of line with its neighbours.
    row.replaceChildren(...(s.mode === "set" || s.mode === "cleared" ? [el("span", `pill ${{ ok: "ready", wait: "doing", none: "done" }[s.tone]}`, s.text)] : []));
    if (s.mode === "set") row.append(act("replace", "Replace", () => { replacing = true; paint("input"); }), act("clear", "Clear", () => { obj[key] = { set: false }; paint("keep"); paintSvBar(); }, "ghost"));
    else if (s.mode === "cleared") row.append(act("keep", "Keep", () => { obj[key] = { set: true }; paint("replace"); paintSvBar(); }));
    else {
      const c = el("input");
      c.type = "password"; c.autocomplete = "new-password"; c.spellcheck = false; c.maxLength = 2000; c.setAttribute("aria-label", `${label}, new value`);
      c.placeholder = was?.set ? "New value" : "Paste the value"; c.value = typeof obj[key] === "string" ? obj[key] : "";
      c.addEventListener("input", () => { obj[key] = c.value || (was?.set ? { set: true } : { set: false }); });
      row.append(c);
      if (was?.set) row.append(act("cancel", "Cancel", () => { replacing = false; obj[key] = { set: true }; paint("replace"); paintSvBar(); }, "ghost"));
    }
    if (focus) (row.querySelector(`[data-a="${focus}"]`) || row.querySelector("input"))?.focus();
  };
  paint();
  box.append(lab, row);
  if (hint) box.append(el("span", "small muted tip", hint));
  return box;
}

/* --- the six tabs --- */

const fieldName = (f) => (isBuiltIn(f) ? BUILT_IN_FIELDS[f.key] : f.label?.trim() || "New field");

function formTab() {
  const form = sv.draft.form, last = form.fields.length - 1;
  const cards = form.fields.map((fd, i) => {
    const built = isBuiltIn(fd), path = `form.fields[${i}]`, card = el("section", "card ff");
    card.dataset.path = path;
    const title = el("strong", "", fieldName(fd)), key = el("code", "", fd.key), t = el("div", "fft"), head = el("div", "ffh");
    t.append(title, key);
    const go = (dir) => { const b = svIconBtn(dir < 0 ? "up" : "down", `Move ${fieldName(fd)} ${dir < 0 ? "up" : "down"}`, () => moveField(i, dir)); b.disabled = dir < 0 ? i === 0 : i === last; b.dataset.dir = String(dir); return b; };
    head.append(t, go(-1), go(1));
    if (!built) head.append(svIconBtn("trash", `Remove ${fieldName(fd)}`, () => { form.fields = form.fields.filter((_, n) => n !== i); redraw(() => $("sv-body").querySelector(".fadd button")?.focus()); }, "ghost del"));
    const grid = el("div", "sgrid");
    grid.append(
      ctlBox("Label", textCtl(fd, "label", { max: 60, spell: true, ph: built ? "The widget's own label" : "What the reporter sees", onInput: () => { title.textContent = fieldName(fd); } }), { path: `${path}.label` }),
      ctlBox("Mode", pickCtl(fd, "mode", FIELD_MODES), { path: `${path}.mode` }),
      ctlBox("Source", pickCtl(fd, "source", FIELD_SOURCES), { path: `${path}.source` }),
    );
    if (!built) grid.append(
      ctlBox("Key", textCtl(fd, "key", { max: 32, onInput: (v) => { key.textContent = v; } }), { path: `${path}.key`, hint: "Letters, digits and _, starting with a letter." }),
      ctlBox("Type", pickCtl(fd, "type", FIELD_TYPES, { onChange: () => redraw(() => focusPath(`${path}.type`)) }), { path: `${path}.type` }),
    );
    card.append(head, grid);
    if (fd.type === "select") card.append(ctlBox("Choices", linesCtl(fd, "choices"), { path: `${path}.choices`, hint: "One choice to a line, from 1 to 20." }));
    return card;
  });
  const n = customCount(form.fields), add = btn("Add field", { ic: "plus", click: () => {
    form.fields = addCustomField(form.fields);
    redraw(() => { const c = [...$("sv-body").querySelectorAll(".ff")].at(-1); c.querySelector("input")?.focus(); c.scrollIntoView({ block: "nearest" }); });
  } });
  add.disabled = n >= MAX_CUSTOM_FIELDS;
  const foot = el("div", "fadd"); foot.append(add, el("span", "small muted", `${n} of ${MAX_CUSTOM_FIELDS} custom fields`));
  return [el("p", "small muted", "The form asks for these fields, in this order. Mode says if a field is shown or needed. Source says who gives the value: the host page, the reporter, or the page first."), ...cards, foot];
}
function moveField(i, dir) {
  const form = sv.draft.form, j = i + dir, name = fieldName(form.fields[i]);
  form.fields = moveItem(form.fields, i, dir);
  $("announce").textContent = `${name} moved to position ${j + 1} of ${form.fields.length}`;
  redraw(() => { const c = $("sv-body").querySelectorAll(".ff")[j]; (c?.querySelector(`[data-dir="${dir}"]:not(:disabled)`) || c?.querySelector("[data-dir]:not(:disabled)"))?.focus(); });
}

function accessTab() {
  const a = sv.draft.access, r = a.rateLimits, rates = el("div", "sgrid");
  rates.append(
    ctlBox("Per device", countCtl(r, "perDeviceHour", true, "Server limit"), { path: "access.rateLimits.perDeviceHour" }),
    ctlBox("Per IP address", countCtl(r, "perIpHour", true, "Server limit"), { path: "access.rateLimits.perIpHour" }),
    ctlBox("Per mailbox", countCtl(r, "perMailboxHour", true, "Server limit"), { path: "access.rateLimits.perMailboxHour" }),
  );
  const limits = svCard("Rate limits", "Letters per hour, from 1 to 1000000. Leave a box empty to use the limit of the server. A mailbox cannot go above the limit of the server.", rates);
  limits.dataset.path = "access.rateLimits";
  return [
    svCard("Websites", "", ctlBox("Allowed websites", linesCtl(a, "allowedOrigins", "https://shop.example.com\nhttps://*.example.com\nhttp://localhost:*"), { path: "access.allowedOrigins", hint: "One origin to a line, at most 20. Leave it empty to let any website send with this key." })),
    svCard("Reporters", "", checkBox("Allow letters from reporters who are not identified", a, "allowAnonymous", { path: "access.allowAnonymous", hint: "Off: a letter must carry a value from the identify call of the host page." })),
    limits,
  ];
}

function privacyTab() {
  const p = sv.draft.privacy, days = el("div", "sgrid");
  days.append(
    ctlBox("Images", countCtl(p, "imageRetentionDays"), { path: "privacy.imageRetentionDays", hint: "Days before Postbox deletes the images of a letter. From 1 to 365." }),
    ctlBox("Closed letters", countCtl(p, "closedLetterRetentionDays"), { path: "privacy.closedLetterRetentionDays", hint: "Days before Postbox deletes a closed letter. From 30 to 730." }),
  );
  return [
    svCard("Screenshot masking", "Postbox always masks password fields, card fields and everything inside data-postbox-mask. No setting turns that off.",
      ctlBox("More selectors to mask", linesCtl(p, "maskSelectors", ".price\n#iban"), { path: "privacy.maskSelectors", hint: "CSS selectors, one to a line, at most 20." })),
    svCard("Retention", "", days),
    svCard("Notice", "", ctlBox("Text for the reporter", textCtl(p, "notice", { area: true, max: 1000, spell: true }), { path: "privacy.notice", hint: "Tells the reporter what goes with the letter. Leave it empty to show no notice." })),
  ];
}

function diagnosticsTab() {
  const one = (key, title, hint) => {
    const d = sv.draft.diagnostics[key], c = svCard(title, hint, checkBox("Capture", d, "enabled", { path: `diagnostics.${key}.enabled` }), ctlBox("Most entries", countCtl(d, "max"), { path: `diagnostics.${key}.max`, hint: "From 0 to 50." }));
    c.dataset.path = `diagnostics.${key}`;
    return c;
  };
  return [
    one("console", "Console", "The errors and warnings that the page wrote to its console."),
    one("network", "Network", "The requests that failed: method, path, status, duration and request id. Postbox never sends bodies, headers or cookies."),
  ];
}

function notifyTab() {
  const n = sv.draft.notify;
  const cards = n.channels.map((c, i) => {
    const def = CHANNELS[c.type], path = `notify.channels[${i}]`, was = savedChannel(sv.base, c), card = el("section", "card"), head = el("div", "ffh"), t = el("div", "fft");
    card.dataset.path = path;
    t.append(el("strong", "", def.label), el("code", "", c.id));
    if (!was) t.append(el("span", "ltag", "New"));
    head.append(t, checkCtl(c, "enabled", "On", `${def.label} channel ${c.id} is on`), svIconBtn("trash", `Remove the ${def.label} channel ${c.id}`, () => { n.channels = n.channels.filter((_, k) => k !== i); redraw(() => $("sv-body").querySelector(".fadd button")?.focus()); }, "ghost del"));
    card.append(head);
    const grid = el("div", "sgrid");
    if (!was) grid.append(ctlBox("Id", textCtl(c, "id", { max: 32, onInput: (v) => { t.querySelector("code").textContent = v; } }), { path: `${path}.id`, hint: "Letters a-z, digits and -." }));
    for (const f of def.fields) {
      const hint = HINTS[`${c.type}.${f.key}`] || "";
      grid.append(f.secret ? secretCtl(f.label, c, f.key, was?.[f.key], `${path}.${f.key}`, hint) : ctlBox(f.label, textCtl(c, f.key, { max: 2000, ph: "https://" }), { path: `${path}.${f.key}`, hint }));
    }
    card.append(grid);
    return card;
  });
  const add = menuButton(btn("Add channel", { ic: "plus" }), () => Object.entries(CHANNELS).map(([type, d]) => ({ label: d.label, click: () => {
    n.channels = addChannel(n.channels, type);
    redraw(() => { const c = [...$("sv-body").querySelectorAll(".ff")].at(-1); c?.querySelector("input:not([type=checkbox])")?.focus(); c?.scrollIntoView({ block: "nearest" }); });
  } })));
  add.disabled = n.channels.length >= MAX_CHANNELS;
  const foot = el("div", "fadd"); foot.append(add, el("span", "small muted", `${n.channels.length} of ${MAX_CHANNELS} channels`));
  return [
    svCard("Messages", "", ctlBox("Quiet spell", countCtl(n, "quietMinutes"), { path: "notify.quietMinutes", hint: "Minutes. After a message, the mailbox sends the next one only when this time has passed, and a burst of letters gives one message with the unread count. From 0 to 1440." })),
    el("p", "small muted", "Postbox sends a message to each channel that is on. A mailbox with no channel uses the Telegram bot of the server, when the server has one. The server seals each secret and never shows it again."),
    ...cards, foot,
  ];
}
const HINTS = {
  "telegram.botToken": "The token of your bot, from BotFather.",
  "telegram.chatId": "The chat that gets the messages.",
  "slack.webhookUrl": "An incoming webhook of your Slack workspace. It must be an https URL.",
  "webhook.url": "Postbox sends a JSON letter.created event to this https URL.",
  "webhook.secret": "Optional. With a secret, each message has a HMAC-SHA256 signature in the Postbox-Signature header.",
};

function widgetTab() {
  const w = sv.draft.widget, l = w.launcher, rows = w.strings, grid = el("div", "sgrid");
  grid.append(
    ctlBox("Position", pickCtl(l, "position", POSITIONS, { none: "Default" }), { path: "widget.launcher.position", hint: "Default: the right side, and the tester can drag it." }),
    ctlBox("Label", textCtl(l, "label", { max: 40, spell: true, ph: "The widget's own text" }), { path: "widget.launcher.label" }),
    ctlBox("Background color", textCtl(l, "background", { max: 7, ph: "#1a2b3c" }), { path: "widget.launcher.background", hint: "Like #fff or #1a2b3c. Empty: the widget's own color." }),
    ctlBox("Text color", textCtl(l, "text", { max: 7, ph: "#ffffff" }), { path: "widget.launcher.text" }),
  );
  const button = svCard("Button", "", grid, checkBox("Hide the button", l, "hidden", { path: "widget.launcher.hidden", hint: "The host page then opens the form with its own button." }));
  button.dataset.path = "widget.launcher";
  const list = el("div", "srows");
  rows.forEach((r, i) => {
    const row = el("div", "srow"), k = textCtl(r, "key", { max: 64, ph: "panel.title" }), v = textCtl(r, "value", { area: true, max: 500, spell: true, ph: "Text" });
    row.dataset.path = `widget.strings.${r.key}`; row.dataset.label = "This text";
    k.setAttribute("aria-label", `Text ${i + 1}, key`); v.setAttribute("aria-label", `Text ${i + 1}, value`);
    row.append(k, v, svIconBtn("trash", `Remove text ${i + 1}`, () => { rows.splice(i, 1); redraw(() => $("sv-body").querySelector(".fadd button")?.focus()); }, "ghost del"));
    list.append(row);
  });
  const add = btn("Add text", { ic: "plus", click: () => { rows.push({ key: "", value: "" }); redraw(() => { const r = [...$("sv-body").querySelectorAll(".srow")].at(-1); r?.querySelector("input")?.focus(); r?.scrollIntoView({ block: "nearest" }); }); } });
  add.disabled = rows.length >= MAX_STRINGS;
  const foot = el("div", "fadd"); foot.append(add, el("span", "small muted", `${rows.length} of ${MAX_STRINGS} texts`));
  const texts = svCard("Texts", "The words of the form, for a translation. A key has 1 to 64 letters, digits, underscores and dots. A value has 1 to 500 characters. Delete a row to use the widget's own text.", list, foot);
  return [button, texts];
}

/* ---------- boot ---------- */

async function start() {
  $("login").hidden = true; $("app").hidden = false;
  ready = true;
  S = decodeHash(location.hash);
  $("q").value = S.q;
  const wantTriage = S.triage;
  S.triage = false; setMode();
  renderFilters(); showLetter(); syncChrome();
  if (settingsRoute(location.hash)) openSettings(settingsRoute(location.hash), false);
  knownCounts = knownProjects = false;
  const names = loadProjects().then(() => { if (sv) $("sv-title").textContent = svTitle(); return items.length && renderList(); }).catch((e) => { if (!(e instanceof AuthError)) toast(`Could not load the mailboxes (${why(e)}).`); });
  if (wantTriage) { tri = { total: 0, done: 0, pending: false }; }
  await Promise.all([names, loadList()]);
  if (!items.length) renderList(); // the empty state can offer the snippet once the mailboxes are known
  if (wantTriage) startTriage(true);
  else if (S.letter) showLetter();
}

$("login-form").addEventListener("submit", (e) => {
  e.preventDefault();
  token = cleanToken($("token").value);
  if (!token) return;
  store.set(token); $("login-error").hidden = true;
  start();
});
$("signout").addEventListener("click", () => signOut());
$("brand").addEventListener("click", (e) => { e.preventDefault(); if (!leaveSettings()) return; if (S.triage) exitTriage(); setFilter({ ...DEFAULT_STATE }); $("q").value = ""; });
let qTimer = 0;
$("q").addEventListener("input", (e) => { clearTimeout(qTimer); qTimer = setTimeout(() => setFilter({ q: e.target.value.trim() }), 280); });
$("q").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); clearTimeout(qTimer); setFilter({ q: e.target.value.trim() }); e.target.blur(); } });
menuButton($("sort"), () => SORTS.map((o) => ({ label: o.label, on: S.sort === o.key, click: () => setFilter({ sort: o.key }) })));
$("group").addEventListener("click", () => { S.group = !S.group; commit(); renderList(); markCurrent(); });
$("pick-all").addEventListener("change", (e) => { if (e.target.checked) items.forEach((i) => picked.add(i.id)); else picked.clear(); renderList(); });
$("more").addEventListener("click", () => loadList(true));
$("help").addEventListener("click", () => $("keys").showModal());
$("settings-btn").addEventListener("click", chooseSettings);
$("keys-close").addEventListener("click", () => $("keys").close());
$("new-btn").addEventListener("click", newLetter);
$("triage-btn").addEventListener("click", () => startTriage());
$("texit").addEventListener("click", exitTriage);
for (const d of document.querySelectorAll("dialog:not(#viewer)")) d.addEventListener("click", (e) => { if (e.target === d && d.id !== "newdlg") d.close(); });
window.addEventListener("popstate", applyHash);
window.addEventListener("hashchange", applyHash);
window.addEventListener("pagehide", saveDraft);
paintTheme();
for (const k of document.querySelectorAll(".mod")) k.textContent = mac ? "Cmd" : "Ctrl";
$("n-save").title = `Add letter (${mac ? "Cmd" : "Ctrl"}+Enter)`;
$("sv-save").title = `Save settings (${mac ? "Cmd" : "Ctrl"}+Enter)`;

/* ---------- sign in on a phone: a one-time code as a QR code ---------- */

let pairTimer = 0;
const NS = "http://www.w3.org/2000/svg";
/** The QR code as an SVG with a 4-module quiet zone, dark on white whatever the theme (phone cameras expect that). */
function qrSvg(qr) {
  const n = qr.size + 8, svg = document.createElementNS(NS, "svg"), bg = document.createElementNS(NS, "rect"), path = document.createElementNS(NS, "path");
  svg.setAttribute("viewBox", `0 0 ${n} ${n}`); svg.setAttribute("shape-rendering", "crispEdges"); svg.setAttribute("aria-hidden", "true");
  bg.setAttribute("width", String(n)); bg.setAttribute("height", String(n)); bg.setAttribute("fill", "#fff");
  let d = "";
  for (let y = 0; y < qr.size; y++) for (let x = 0; x < qr.size; x++) if (qr.getModule(x, y)) d += `M${x + 4} ${y + 4}h1v1h-1z`;
  path.setAttribute("d", d); path.setAttribute("fill", "#000");
  svg.append(bg, path);
  return svg;
}
async function newPairCode() {
  clearInterval(pairTimer);
  const box = $("pair-qr"), left = $("pair-left");
  box.classList.remove("expired"); box.replaceChildren(el("span", "ph", "Making a code…")); left.textContent = ""; $("pair-new").hidden = true;
  try {
    const [{ code, expires_at }, { default: qrcodegen }] = await Promise.all([send("POST", "/api/pair", {}), import("/qr.js")]);
    box.replaceChildren(qrSvg(qrcodegen.QrCode.encodeText(`${location.origin}/#pair=${code}`, qrcodegen.QrCode.Ecc.MEDIUM)));
    const end = new Date(expires_at).getTime();
    const tick = () => {
      const s = Math.max(0, Math.round((end - Date.now()) / 1000));
      if (s) { left.textContent = `Works once, for ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} more`; return; }
      clearInterval(pairTimer); box.classList.add("expired"); left.textContent = "This code has expired. Make a new one."; $("pair-new").hidden = false; $("pair-new").focus();
    };
    tick(); pairTimer = setInterval(tick, 1000);
  } catch (e) {
    if (e instanceof AuthError) return;
    box.replaceChildren(el("span", "ph bad", `Could not make a code: ${why(e)}.`)); $("pair-new").hidden = false;
  }
}
/** "iOS 18.2 · Safari 18.2" from the user agent the phone signed in with; the label as it is when it is not a user agent. */
const phoneName = (label) => {
  if (!label) return "Unknown phone";
  const d = describeUa(label);
  return [d.os, d.device !== "Browser" && d.device].filter(Boolean).join(" · ") || label;
};
async function loadDevices() {
  try {
    const rows = await getJson("/api/devices");
    $("pair-devices").replaceChildren(...rows.map((r) => {
      const name = el("b", "", phoneName(r.label)), who = el("div", "who");
      name.title = r.label || "";
      who.append(name, el("span", "small muted", `${r.current ? "This browser. " : ""}Added ${relativeTime(r.created_at)}, last used ${relativeTime(r.last_used_at)}`));
      const li = el("li");
      li.append(who, btn("Revoke", { cls: "small-btn", title: `Sign out ${phoneName(r.label)}`, click: () => revokeDevice(r) }));
      return li;
    }));
    $("pair-devs").hidden = !rows.length;
    $("pair-devs-msg").textContent = "";
  } catch (e) {
    if (!(e instanceof AuthError)) { $("pair-devs").hidden = false; $("pair-devs-msg").textContent = `Could not load the signed-in phones: ${why(e)}.`; }
  }
}
async function revokeDevice(r) {
  if (r.current) return signOut(); // this browser holds the token: signing out revokes it
  try {
    await api(`/api/devices/${r.id}`, { method: "DELETE" });
    await loadDevices();
  } catch (e) {
    if (!(e instanceof AuthError)) $("pair-devs-msg").textContent = `Could not sign the phone out: ${why(e)}.`;
  }
}
$("pair").addEventListener("click", () => { $("pairdlg").showModal(); newPairCode(); loadDevices(); });
$("pair-new").addEventListener("click", newPairCode);
$("pair-close").addEventListener("click", () => $("pairdlg").close());
$("pairdlg").addEventListener("close", () => { clearInterval(pairTimer); $("pair-qr").replaceChildren(); });

/** The phone side: #pair=<code> from the QR code is traded for the token, then removed from the address and history. */
async function claimPair(code) {
  history.replaceState(null, "", location.pathname + location.search + "#/");
  try {
    const res = await fetch("/api/pair/claim", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.token) throw new Error(j.error || `${res.status}`);
    token = cleanToken(j.token); store.set(token); start();
  } catch (e) {
    signOut(`This phone could not sign in: ${e.message}. On your computer, open Sign in on your phone for a new code, or paste the admin token here.`);
  }
}

const pairCode = /^#pair=([0-9a-f]{32})$/.exec(location.hash)?.[1];
if (pairCode) claimPair(pairCode);
else if (token) start(); else { $("login").hidden = false; $("token").focus(); }
