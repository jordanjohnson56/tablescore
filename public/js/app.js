import {
  CRITERIA, BAND_LABELS, RECOMMEND_FREQUENCIES, bandIndex, finalScore, formatNumber, rawAverage, scaleEntry, scoredCount,
  rescoreStatus, isProvisional, weightTotal, weightsProblem,
} from "./rubric.js";
import {
  STAGES, STAGE_LABELS, PLATFORMS, DEFAULT_CURRENCY, targetCurrency, claudeExport, isDecided, isWatching, isHiddenType,
  summaryStats, visibleGames, sortWatchlist, watchHints, predictionToUse, monthLabel, rankings, bggUrl, bgoSearchUrl, STATUSES,
  bggDrift as driftWith, bggUpdates, rowNumber,
} from "./watchlist.js";
import {
  LIST_SORTS, CHOICE_FILTERS, RANGE_FILTERS, PLAYER_COUNTS, playerCountLabel, statusLabel, noFilters, cleanFilters, activeFilters,
  clearFilter, listGames,
} from "./list.js";
import { api } from "./api.js";
import { latestOnly, SUPERSEDED } from "./latest.js";
import { sharedPoll } from "./poll.js";
import { applySaved, createSaveQueue, mergeGames } from "./saves.js";
import { canRefresh, isStale, repaintsAfterRefresh, syncStep, syncToast } from "./refresh.js";
import { MERGED, UPDATED, createScrollMemory, goesBack, screenKey } from "./nav.js";

const view = document.getElementById("view");
let state = { settings: null, games: [], bgg: { configured: false }, claude: { configured: false } };
const DEFAULT_PREFS = { filters: null, sort: "score", q: "", predSort: "recent", discoverQ: "" };
const prefs = loadPrefs();

// ---------- helpers ----------

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const final = (g) => finalScore(g.scores, state.settings);
const byId = (id) => state.games.find((g) => g.id === id);
const shownGames = () => visibleGames(state.games, state.settings);
const ranked = () => rankings(state.games, state.settings);

function loadPrefs() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem("tablescore.prefs") || "{}");
  } catch {
    /* unreadable: start from the defaults */
  }
  const { filter, ...rest } = saved || {}; // `filter` was the old chip row's choice
  return { ...DEFAULT_PREFS, ...rest, filters: cleanFilters(rest.filters) };
}
function savePrefs() {
  try {
    localStorage.setItem("tablescore.prefs", JSON.stringify(prefs));
  } catch {
    /* private mode: prefs just don't persist */
  }
}

let toastTimer;
function toast(msg, ms = 2600) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), ms);
}

function players(g) {
  if (!g.minPlayers) return "";
  const range = g.minPlayers === g.maxPlayers ? `${g.minPlayers}` : `${g.minPlayers}–${g.maxPlayers}`;
  return `${range}p${g.bestPlayers ? ` (best ${g.bestPlayers})` : ""}`;
}

function metaDetails(g) {
  return [players(g), g.playTime ? `${g.playTime} min` : "", g.bggWeight ? `wt ${formatNumber(g.bggWeight, 1)}` : ""]
    .filter(Boolean)
    .join(" · ");
}

/** Score to type into BGG, if it differs from what BGG currently has. */
const bggDrift = (g) => driftWith(g, state.settings);

// ---------- save queue: debounced PATCH per game, kept and retried until it lands ----------

const SAVE_LABELS = { saved: "Saved", saving: "Saving…", error: "Not saved" };
let saveFailed = false; // a failure was toasted, so recovery gets a toast too
const saves = createSaveQueue({
  patch: (id, body, opts) => api.patch(`/api/games/${id}`, body, opts),
  // The open page holds this same object, so updating it in place keeps the page current.
  apply: (id, saved, unsent) => {
    const g = byId(id);
    if (g) applySaved(g, saved, unsent);
  },
  onState: (s) => {
    setSaveState(SAVE_LABELS[s]);
    if (s === "error" && !saveFailed) {
      saveFailed = true;
      toast("Couldn't save. Will keep trying.", 5000);
    } else if (s === "saved" && saveFailed) {
      saveFailed = false;
      toast("Saved");
    }
  },
  // The field was dropped; show the stored value again.
  onReject: async (id, err) => {
    toast(`Couldn't save: ${err.message}`, 5000);
    try {
      await reload();
      route();
    } catch {
      /* server unreachable; the page keeps what it has */
    }
  },
});
const queueSave = (id, patch) => saves.queue(id, patch);
function setSaveState(text) {
  const el = document.getElementById("save-state");
  if (el) el.textContent = text;
}
window.addEventListener("pagehide", () => saves.flushAll({ keepalive: true }));
// Coming back (into view, from the back/forward cache, or online): send what is waiting, then catch up.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") return saves.flushAll({ keepalive: true });
  saves.retry();
  resume();
});
window.addEventListener("pageshow", (e) => {
  saves.retry();
  if (e.persisted) resume();
});
window.addEventListener("online", () => {
  saves.retry();
  resume();
});

// ---------- router ----------

// Each tab's renderer, matched by hash prefix; anything else is the games list.
const TABS = { watchlist: renderWatchlist, discover: renderDiscover, summary: renderSummary, settings: renderSettings, games: renderList };

function route() {
  const hash = location.hash || "#/";
  // Screens that were merged into Discover; old links and bookmarks land there.
  if (MERGED.some((h) => hash.startsWith(h))) return void location.replace("#/discover");
  closeMore();
  // A repaint of the list (a background refresh) leaves the panel open over it.
  if (screenKey(hash) !== "#/") filterSheet.close();
  paintUpdateButtons();
  // A prediction page sits under Discover, wherever it was opened from.
  const tab = hash.startsWith("#/predict/") ? "discover" : Object.keys(TABS).find((t) => hash.startsWith(`#/${t}`)) || "games";
  // On a phone, Summary and Settings are reached through More, so More lights up for them.
  const current = (t) => t === tab || (t === "more" && (tab === "summary" || tab === "settings"));
  document.querySelectorAll(".tabs [data-tab]").forEach((a) => {
    if (current(a.dataset.tab)) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  const m = hash.match(/^#\/g\/(\d+)/);
  if (m) return renderScorer(Number(m[1]), hash.endsWith(UPDATING));
  if (hash === UPDATED) return renderUpdated();
  const p = hash.match(/^#\/predict\/(bgg|game)\/(\d+)(?:\?name=(.*))?/);
  if (p) return renderPrediction(p[1], Number(p[2]), p[3] ? decodeURIComponent(p[3]) : "");
  return TABS[tab]();
}

/**
 * Draw the open screen and scroll to `y`, putting back the `<details>` open flags in `open` if given.
 * The one place the page scrolls after route(): a navigation passes the y from scroll memory, a
 * repaint in place passes the y it had.
 */
function show(y, open = null) {
  route();
  if (open) {
    view.querySelectorAll("details").forEach((d, i) => {
      if (i < open.length) d.open = open[i];
    });
  }
  window.scrollTo(0, y);
}

// The Games list, Watchlist and Summary keep their position while a game or prediction page is
// open, so Back (the arrow, the system gesture or the tab) returns to the same place.
const scrollMemory = createScrollMemory();
// The app sets every scroll position itself; the browser restoring one first would spoil the y read on leaving.
try {
  history.scrollRestoration = "manual";
} catch {
  /* not supported; the y is set after every draw anyway */
}

/**
 * Record on the current history entry the hash beneath it (null when unknown), once. A pushed entry
 * arrives without state; one reached by Back or Forward keeps its stamp. goesBack() reads it.
 */
function stampEntry(from) {
  if (history.state?.from !== undefined) return;
  try {
    history.replaceState({ ...history.state, from }, "");
  } catch {
    /* rate limited; the arrow then pushes, as a plain link */
  }
}

/** Go back to `href` when it is the entry beneath, otherwise open it as a new entry. */
function backOr(href) {
  if (goesBack(history.state, href)) history.back();
  else location.hash = href;
}

window.addEventListener("hashchange", (e) => {
  const from = new URL(e.oldURL).hash;
  stampEntry(from);
  // A prediction page opened from Discover goes back there.
  if (location.hash.startsWith("#/predict/")) predictBack = from.startsWith("#/discover") ? "#/discover" : null;
  // Before the first load succeeds there is no state to show, so a tab tap tries the load again.
  if (!booted) return void boot();
  scrollMemory.leave(from, location.hash, window.scrollY);
  show(scrollMemory.arrive(from, location.hash));
  // The repaint after an owed refresh keeps whatever position show() just set.
  if (refreshOwed) refresh({ force: true });
});

// The back arrow on a game or prediction page goes back when the entry beneath is the screen it
// names, so returning adds no history; otherwise it opens its href as before.
view.addEventListener("click", (e) => {
  const a = e.target.closest("a.back");
  if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  if (!goesBack(history.state, a.getAttribute("href"))) return;
  e.preventDefault();
  history.back();
});

// ---------- list ----------

const FILTER_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4"/></svg>`;
const CLOSE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>`;
const filtered = () => listGames(state.games, state.settings, prefs);
const gameCount = (n) => `${n} ${n === 1 ? "game" : "games"}`;

function renderList() {
  view.innerHTML = `
    <div class="toolbar">
      <div class="toolbar-row">
        <input type="search" id="q" placeholder="Search ${shownGames().length} games" value="${esc(prefs.q)}" aria-label="Search games">
        <select id="sort" aria-label="Sort">
          ${LIST_SORTS.map(({ key, label }) => `<option value="${key}" ${prefs.sort === key ? "selected" : ""}>${label}</option>`).join("")}
        </select>
        <button class="btn filter-btn" id="filter-open" type="button" aria-haspopup="dialog" aria-controls="filters" aria-expanded="${filterSheet.isOpen()}">
          ${FILTER_ICON}<span class="word">Filters</span><span class="filter-count" id="filter-count"></span>
        </button>
      </div>
      <div class="chips" id="filter-tags" role="group" aria-label="Active filters"></div>
      <p class="list-count muted" id="count" aria-live="polite"></p>
    </div>
    <ul class="list" id="games"></ul>`;
  fillList();
  view.querySelector("#q").addEventListener("input", (e) => {
    prefs.q = e.target.value;
    savePrefs();
    fillList();
  });
  view.querySelector("#sort").addEventListener("change", (e) => {
    prefs.sort = e.target.value;
    savePrefs();
    fillList();
  });
  view.querySelector("#filter-open").addEventListener("click", () => filterSheet.open());
  view.querySelector("#filter-tags").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    setFilters(b.dataset.clear ? clearFilter(prefs.filters, b.dataset.clear) : noFilters());
    view.querySelector("#filter-open").focus(); // the tapped tag is gone
  });
  view.querySelector("#games").addEventListener("click", (e) => {
    if (!e.target.closest("[data-act=clear-filters]")) return;
    setFilters(noFilters());
    view.querySelector("#filter-open").focus();
  });
}

/** Everything on the Games screen that follows from the search, sort and filters. */
function fillList() {
  const list = filtered();
  const ranks = ranked();
  const active = activeFilters(prefs.filters, state.settings);
  view.querySelector("#filter-open").setAttribute("aria-label", active.length ? `Filters, ${active.length} active` : "Filters");
  const count = view.querySelector("#filter-count");
  count.textContent = active.length;
  count.hidden = !active.length;
  const tags = view.querySelector("#filter-tags");
  tags.hidden = !active.length;
  tags.innerHTML = active
    .map((t) => `<button class="chip tag-chip" type="button" data-clear="${t.key}" aria-label="Remove filter: ${esc(t.label)}">${esc(t.label)}${CLOSE_ICON}</button>`)
    .join("") + `<button class="chip clear-chip" type="button">Clear all</button>`;
  view.querySelector("#count").textContent = gameCount(list.length);
  view.querySelector("#games").innerHTML = list.length
    ? list.map((g) => rowHtml(g, ranks)).join("")
    : `<li class="empty">${shownGames().length
        ? `No games match.${active.length ? ` <div class="btn-row centered"><button class="btn" type="button" data-act="clear-filters">Clear all filters</button></div>` : ""}`
        : state.games.length ? "Every game is hidden: Settings can hide watched games and expansions from this list." : 'No games yet. Import your spreadsheet or use <a href="#/discover">Discover</a>.'}</li>`;
  const done = document.getElementById("filter-done");
  done.textContent = list.length ? `Show ${gameCount(list.length)}` : "No games match";
  document.getElementById("filter-clear").disabled = !active.length;
}

function setFilters(filters) {
  prefs.filters = filters;
  savePrefs();
  fillList();
}

/** Status and tags stay fixed; only the details after them truncate. */
function metaHtml(g, tags) {
  const details = metaDetails(g);
  return [
    g.status ? `<span class="status">${esc(g.status)}</span>` : "",
    tags ? `<span class="tags">${tags}</span>` : "",
    details ? `<span class="details">${g.status ? "· " : ""}${esc(details)}</span>` : "",
  ].join("");
}

function thumbHtml(g) {
  return g.thumbnail
    ? `<img class="thumb" src="${esc(g.thumbnail)}" alt="" loading="lazy" referrerpolicy="no-referrer">`
    : `<div class="thumb" aria-hidden="true"></div>`;
}

/** "#3 of 105", with "tied" when another game shares the place. */
function rankText(rank, total) {
  return `#${rank.place} of ${total}${rank.tied ? " · tied" : ""}`;
}

/** The thumbnail, with the game's place in the rankings on its corner when it has one. */
function rankedThumbHtml(g, ranks) {
  const rank = ranks.get(g.id);
  if (!rank) return thumbHtml(g);
  return `<div class="rank-thumb">${thumbHtml(g)}<span class="rank-chip${rank.place <= 3 ? " podium" : ""}"
    title="Ranked ${esc(rankText(rank, ranks.total))}" aria-label="Ranked ${esc(rankText(rank, ranks.total))}">${rank.place}</span></div>`;
}

function rowHtml(g, ranks) {
  const f = final(g);
  const n = scoredCount(g.scores);
  const tags = [
    isWatching(g) ? `<span class="tag" title="Watching: ${esc(STAGE_LABELS[g.watchStage])}">Watch</span>` : "",
    g.type === "Expansion" ? `<span class="tag">Exp</span>` : "",
    f != null && isProvisional(g) ? `<span class="tag" title="Fewer than 3 plays">Prov</span>` : "",
    n > 0 && n < 7 ? `<span class="tag warn">${n}/7</span>` : "",
    g.avoidTheme ? `<span class="tag danger">Avoid</span>` : "",
    bggDrift(g) != null ? `<span class="tag warn" title="BGG rating differs">BGG</span>` : "",
  ].join("");
  const num = rowNumber(g, state.settings);
  const badge = {
    score: () => `<div class="num">${formatNumber(num.value)}</div><div class="lbl">score</div>`,
    predicted: () => `<div class="num predicted">${formatNumber(num.value)}</div><div class="lbl">predicted</div>`,
    bgg: () => `<div class="num old">${formatNumber(num.value)}</div><div class="lbl">old</div>`,
    none: () => `<div class="num old">—</div>`,
  }[num.kind]();
  return `<li class="${g.avoidTheme ? "avoid" : ""}"><a class="game-row" href="#/g/${g.id}">
    ${rankedThumbHtml(g, ranks)}
    <div class="info"><div class="name">${esc(g.name)}</div><div class="meta">${metaHtml(g, tags)}</div></div>
    <div class="score-badge">${badge}</div></a></li>`;
}

// ---------- Update BGG flow ----------
// Started from More or the sidebar: it walks the games whose BGG rating needs updating, whatever the
// list's filters say. Its game pages carry UPDATING on the hash, so Back and a reload stay in the flow.

const UPDATING = "?update";
let skipped = new Set(); // game ids skipped since the flow was started

/** The games the flow still has to show: everything that needs updating, less the skipped ones. */
const toUpdate = () => bggUpdates(state.games, state.settings).filter((g) => !skipped.has(g.id));

/** Open the first game still to do, other than the one just handled, or the All done screen. */
function nextUpdate(fromId = null) {
  const next = toUpdate().find((g) => g.id !== fromId);
  const hash = next ? `#/g/${next.id}${UPDATING}` : UPDATED;
  if (location.hash === hash) show(0); // no hashchange fires for the page already open
  else location.hash = hash;
}

function startUpdates() {
  skipped = new Set();
  nextUpdate();
}

/** More's row and the sidebar's item: how many games need updating, disabled at none. */
function paintUpdateButtons() {
  const n = state.settings ? bggUpdates(state.games, state.settings).length : 0;
  document.querySelectorAll(".update-bgg").forEach((b) => (b.disabled = !n));
  document.getElementById("more-update-note").textContent = n ? `${gameCount(n)} to update` : "All up to date";
  const count = document.getElementById("side-update-count");
  count.textContent = n;
  count.hidden = !n;
}

function renderUpdated() {
  const left = bggUpdates(state.games, state.settings);
  const allSkipped = left.every((g) => skipped.has(g.id));
  view.innerHTML = `
    <div class="all-done">
      <h1 tabindex="-1">${allSkipped ? `All done${left.length ? `, ${left.length} skipped` : ""}` : `${gameCount(left.length)} to update`}</h1>
      <p class="muted">${!left.length ? "Every BGG rating matches your Tablescore."
        : allSkipped ? "Skipped games come up again next time you update BGG." : "These still have a different rating on BGG."}</p>
      <div class="btn-row centered">
        ${allSkipped ? "" : `<button class="btn" type="button" id="update-rest">Update them</button>`}
        <a class="btn primary" href="#/">Back to games</a>
      </div>
    </div>`;
  view.querySelector("#update-rest")?.addEventListener("click", startUpdates);
  view.querySelector("h1").focus({ preventScroll: true });
}

// ---------- scorer ----------

/** A game's page. `updating` is true inside the Update BGG flow, where rating or skipping moves on. */
function renderScorer(id, updating = false) {
  const g = byId(id);
  if (!g) {
    view.innerHTML = `<p class="empty">That game isn't in your list. <a href="#/">Back to games</a></p>`;
    return;
  }
  const w = state.settings.weights;
  const watching = isWatching(g);
  // A game with no BGG ID has no photo or BGG details; a watched one gets this up top, past the long scorer.
  const linkHtml = !g.bggId && state.bgg.configured
    ? `<div id="link" class="card"><div class="btn-row"><button class="btn" id="link-open" type="button">Link to BGG for photo &amp; details</button></div></div>`
    : "";
  view.innerHTML = `
    <header class="score-head">
      ${watching && !updating
        ? `<a class="back" href="#/watchlist" aria-label="Back to the Watchlist">‹</a>`
        : `<a class="back" href="#/" aria-label="Back to games">‹</a>`}
      <div class="title">
        <div class="name ${g.avoidTheme ? "avoid-name" : ""}">${esc(g.name)}</div>
        <div class="save-state" id="save-state">${esc(saves.busy() ? SAVE_LABELS[saves.state()] : rescoreStatus(g.scores))}</div>
        <div id="rank"></div>
      </div>
      <div class="final" id="final"></div>
    </header>
    <div id="drift"></div>
    <div id="prediction"></div>
    ${watching ? watchHtml(g) + linkHtml : ""}
    ${watching ? `<details class="score-it"><summary>Score it</summary>` : ""}
    <div class="crit-grid">${CRITERIA.map((c) => `
      <section class="card crit" data-k="${c.key}">
        <div class="crit-top">
          <span class="cname">${esc(c.name)}</span>
          <span class="weight">${w[c.key]}% · ${esc(c.yardstick)}</span>
          <span class="val"></span>
        </div>
        <div class="ask">${esc(c.ask)}</div>
        <div class="slider-row">
          <input type="range" min="0" max="10" step="0.5" aria-label="${esc(c.name)}">
          <button class="clear" type="button" aria-label="Clear ${esc(c.name)}">×</button>
        </div>
        <div class="band"></div>
        <details><summary>Guide</summary>
          <p>${esc(c.purpose)}</p>
          <ol>${c.bands.map((b, i) => `<li data-i="${i}"><b>${BAND_LABELS[i]}</b> ${esc(b)}</li>`).join("")}</ol>
        </details>
      </section>`).join("")}</div>
    ${watching ? "</details>" : watchHtml(g)}
    <section class="card">
      <h2 style="margin-top:0">Details</h2>
      <label class="field"><span>Logged plays</span>
        <div class="stepper">
          <button class="btn" type="button" data-step="-1" aria-label="One fewer play">−</button>
          <input type="number" id="plays" min="0" inputmode="numeric" value="${esc(g.plays)}">
          <button class="btn" type="button" data-step="1" aria-label="One more play">+</button>
        </div>
      </label>
      <label class="field"><span>Status</span>
        <select id="status">${STATUSES
          .map((s) => `<option value="${esc(s)}" ${g.status === s ? "selected" : ""}>${s || "Not in collection"}</option>`).join("")}</select>
      </label>
      <label class="toggle"><input type="checkbox" id="avoid" ${g.avoidTheme ? "checked" : ""}> Avoid theme (demons, spirits, horror)</label>
      <label class="toggle"><input type="checkbox" id="wont" ${g.wontScore ? "checked" : ""}> Won't score</label>
      <label class="toggle"><input type="checkbox" id="calib" ${g.calibration ? "checked" : ""}> Calibration game</label>
      <label class="field"><span>Notes</span><textarea id="notes">${esc(g.notes)}</textarea></label>
      <dl class="facts">
        <div><dt>BGG rating</dt><dd>${formatNumber(g.bggRating)}</dd></div>
        <div><dt>Old rating (sheet)</dt><dd>${formatNumber(g.oldRating)}</dd></div>
        <div><dt>BGG average</dt><dd>${formatNumber(g.bggAvg, 2)}</dd></div>
        <div><dt>Raw average</dt><dd id="raw">—</dd></div>
        <div><dt>Players</dt><dd>${esc(players(g) || "—")}</dd></div>
        <div><dt>Play time</dt><dd>${g.playTime ? `${g.playTime} min` : "—"}</dd></div>
        <div><dt>Weight</dt><dd>${formatNumber(g.bggWeight, 2)}</dd></div>
        <div><dt>Year</dt><dd>${g.year ?? "—"}</dd></div>
      </dl>
      ${gameLinksHtml(g.bggId, g.name)}
      ${watching ? "" : linkHtml}
      <div class="btn-row"><button class="btn danger" id="del" type="button">Delete game</button></div>
    </section>`;

  const paintHead = () => {
    const f = final(g);
    const n = scoredCount(g.scores);
    const [, label] = f != null ? scaleEntry(f) : [];
    const ranks = ranked();
    const rank = ranks.get(g.id);
    view.querySelector("#rank").innerHTML = rank
      ? `<span class="rank-pill${rank.place <= 3 ? " podium" : ""}">${esc(rankText(rank, ranks.total))}</span>`
      : "";
    view.querySelector("#final").innerHTML = f != null
      ? `<div class="num">${formatNumber(f)}</div><div class="lbl">${esc(label)}${isProvisional(g) ? " · prov." : ""}</div>`
      : `<div class="num" style="color:var(--muted)">${n}/7</div><div class="lbl">criteria</div>`;
    const raw = rawAverage(g.scores, state.settings);
    view.querySelector("#raw").textContent = raw == null ? "—" : raw.toFixed(2);
    const d = bggDrift(g);
    const left = updating ? toUpdate().length : 0;
    const skip = updating ? `<button class="btn" type="button" data-act="skip">${d != null ? "Skip" : left ? "Next game" : "Finish"}</button>` : "";
    view.querySelector("#drift").innerHTML = d != null
      ? `<div class="notice drift">
          ${updating ? `<p class="left">Updating BGG · ${left} left</p>` : ""}
          <p>Rate it <b>${formatNumber(d)}</b> on BGG${g.bggRating != null ? ` (it has ${formatNumber(g.bggRating)})` : ""}.</p>
          <div class="btn-row">
            <a class="btn primary" data-act="open" href="${esc(bggUrl(g.bggId))}" target="_blank" rel="noopener">Copy ${formatNumber(d)} &amp; open BGG</a>
            <button class="btn" type="button" data-act="done">I've rated it</button>
            ${skip}
          </div>
        </div>`
      : updating
        ? `<div class="notice drift">
            <p class="left">Updating BGG · ${left} left</p>
            <p>Nothing to update on BGG for this game.</p>
            <div class="btn-row">${skip}</div>
          </div>`
        : "";
    paintUpdateButtons();
  };

  // The notice repaints on every score change, so its buttons are handled here.
  view.querySelector("#drift").addEventListener("click", async (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "skip") {
      if (bggDrift(g) != null) skipped.add(g.id);
      return nextUpdate(g.id);
    }
    const d = bggDrift(g);
    if (!act || d == null) return;
    const rating = Number(formatNumber(d));
    if (act === "open") {
      copyText(String(rating)).then(() => toast(`Copied ${rating}`));
      return; // the link itself opens BGG
    }
    const page = location.hash;
    try {
      const saved = await api.post(`/api/games/${g.id}/bgg-rated`, { rating });
      g.bggRating = saved.bggRating;
      paintUpdateButtons();
      if (location.hash !== page) return; // left while it saved
      if (updating) return nextUpdate(g.id);
      paintHead();
      toast("Marked as rated on BGG");
    } catch (err) {
      toast(`Couldn't save: ${err.message}`, 5000);
    }
  });

  const paintCrit = (card) => {
    const c = CRITERIA.find((x) => x.key === card.dataset.k);
    const v = g.scores[c.key];
    const set = typeof v === "number";
    card.classList.toggle("unset", !set);
    card.querySelector(".val").textContent = set ? formatNumber(v, v % 1 ? 1 : 0) : "—";
    const range = card.querySelector("input");
    if (document.activeElement !== range) range.value = set ? v : 5;
    const bi = set ? bandIndex(v) : -1;
    card.querySelector(".band").innerHTML = set ? `<b>${BAND_LABELS[bi]}</b> ${esc(c.bands[bi])}` : "Not scored yet. Drag to score.";
    card.querySelectorAll("li").forEach((li) => li.classList.toggle("on", Number(li.dataset.i) === bi));
  };

  view.querySelectorAll(".crit").forEach((card) => {
    const key = card.dataset.k;
    const range = card.querySelector("input");
    const setVal = (v) => {
      g.scores[key] = v;
      paintCrit(card);
      paintHead();
      queueSave(g.id, { scores: { [key]: v } });
    };
    range.addEventListener("input", () => setVal(Number(range.value)));
    // A tap on an unset slider at its resting value fires no input event; count it.
    range.addEventListener("pointerup", () => {
      if (typeof g.scores[key] !== "number") setVal(Number(range.value));
    });
    card.querySelector(".clear").addEventListener("click", () => setVal(null));
    paintCrit(card);
  });
  paintHead();

  const plays = view.querySelector("#plays");
  const setPlays = (n) => {
    g.plays = Math.max(0, Math.floor(n) || 0);
    plays.value = g.plays;
    paintHead();
    queueSave(g.id, { plays: g.plays });
  };
  plays.addEventListener("change", () => setPlays(Number(plays.value)));
  view.querySelectorAll("[data-step]").forEach((b) => b.addEventListener("click", () => setPlays(g.plays + Number(b.dataset.step))));
  view.querySelector("#status").addEventListener("change", (e) => queueSave(g.id, { status: (g.status = e.target.value) }));
  view.querySelector("#avoid").addEventListener("change", (e) => {
    g.avoidTheme = e.target.checked;
    view.querySelector(".score-head .name").classList.toggle("avoid-name", g.avoidTheme);
    queueSave(g.id, { avoidTheme: g.avoidTheme });
  });
  view.querySelector("#wont").addEventListener("change", (e) => queueSave(g.id, { wontScore: (g.wontScore = e.target.checked) }));
  view.querySelector("#calib").addEventListener("change", (e) => queueSave(g.id, { calibration: (g.calibration = e.target.checked) }));
  view.querySelector("#notes").addEventListener("input", (e) => queueSave(g.id, { notes: (g.notes = e.target.value) }));
  bindWatch(g);
  paintGamePrediction(g);
  view.querySelector("#link-open")?.addEventListener("click", async () => {
    const box = view.querySelector("#link");
    box.innerHTML = `<p class="small">Pick the BGG entry for this game. That fetches its photo and details.</p>
      <ul class="list" id="link-results"><li class="empty">Searching…</li></ul>`;
    const results = box.querySelector("#link-results");
    try {
      const rows = (await api.get(`/api/bgg/search?q=${encodeURIComponent(g.name)}`))
        .filter((r, i, all) => all.findIndex((x) => x.bggId === r.bggId) === i);
      results.innerHTML = rows.length
        ? rows.map((r) => `<li><div class="game-row">
            <div class="info"><div class="name">${esc(r.name)}</div><div class="meta">${r.year ?? ""}</div></div>
            ${r.inList ? `<span class="tag">In list</span>` : `<button class="btn primary" data-link="${r.bggId}">Link</button>`}
          </div></li>`).join("")
        : `<li class="empty">No matches on BGG.</li>`;
    } catch (err) {
      results.innerHTML = `<li class="empty">${esc(err.message)}</li>`;
    }
    results.addEventListener("click", async (e) => {
      const b = e.target.closest("[data-link]");
      if (!b) return;
      b.disabled = true;
      b.textContent = "Linking…";
      try {
        applySaved(g, await api.post(`/api/games/${g.id}/link-bgg`, { bggId: Number(b.dataset.link) }), saves.unsent(g.id));
        renderScorer(g.id);
      } catch (err) {
        b.disabled = false;
        b.textContent = "Link";
        toast(err.message, 5000);
      }
    });
  });

  view.querySelector("#del").addEventListener("click", async () => {
    if (!confirm(`Delete ${g.name} and its scores? This can't be undone.`)) return;
    try {
      saves.drop(g.id);
      await api.del(`/api/games/${g.id}`);
      state.games = state.games.filter((x) => x.id !== g.id);
      backOr("#/");
      toast(`Deleted ${g.name}`);
    } catch (e) {
      toast(`Couldn't delete: ${e.message}`, 5000);
    }
  });
}

// ---------- watch section ----------

/** Start/stop watching and every watch field. Stopping keeps the fields. */
function watchHtml(g) {
  if (!isWatching(g)) {
    return `<section class="card watch">
      <h2 style="margin-top:0">Watch</h2>
      <p class="small muted">Follow a crowdfunded game until backers have it and reviews are out. Watched games leave the main list, Summary and Claude export.</p>
      <div class="btn-row"><button class="btn" type="button" id="watch-start">Start watching</button></div>
    </section>`;
  }
  const opt = (list, cur, blank) =>
    (blank ? `<option value="" ${cur ? "" : "selected"}>${blank}</option>` : "") +
    list.map((o) => `<option value="${o.key}" ${cur === o.key ? "selected" : ""}>${esc(o.label)}</option>`).join("");
  return `<section class="card watch">
    <h2 style="margin-top:0">Watching</h2>
    <label class="field"><span>Watch stage</span><select data-watch="watchStage">${opt(STAGES, g.watchStage)}</select></label>
    <label class="field"><span>Predicted score (0–10)</span>
      <input type="number" data-watch="predictedScore" min="0" max="10" step="0.1" inputmode="decimal" value="${g.predictedScore ?? ""}"></label>
    <div class="pair">
      <label class="field"><span>Target price</span>
        <input type="number" data-watch="targetPrice" min="0" step="0.01" inputmode="decimal" value="${g.targetPrice ?? ""}"></label>
      <label class="field currency"><span>Currency</span>
        <input type="text" data-watch="targetCurrency" maxlength="3" autocapitalize="characters" placeholder="${DEFAULT_CURRENCY}" value="${esc(g.targetCurrency ?? "")}"></label>
    </div>
    <label class="field"><span>Platform</span><select data-watch="platform">${opt(PLATFORMS, g.platform, "Not set")}</select></label>
    <label class="field"><span>Campaign URL</span>
      <input type="url" data-watch="campaignUrl" inputmode="url" placeholder="https://" value="${esc(g.campaignUrl ?? "")}"></label>
    ${/^https?:\/\//.test(g.campaignUrl ?? "") ? `<p class="small"><a href="${esc(g.campaignUrl)}" target="_blank" rel="noopener">Open campaign</a></p>` : ""}
    <div class="pair">
      <label class="field"><span>Campaign ends</span><input type="date" data-watch="campaignEnd" value="${esc(g.campaignEnd ?? "")}"></label>
      <label class="field"><span>Estimated delivery</span><input type="month" data-watch="deliveryEst" placeholder="YYYY-MM" value="${esc(g.deliveryEst ?? "")}"></label>
    </div>
    <div class="btn-row"><button class="btn" type="button" id="watch-stop">Stop watching</button></div>
  </section>`;
}

/** Save a watch stage, then redraw: it changes the game page's layout and the Watchlist's order. */
function setStage(g, stage, redraw) {
  g.watchStage = stage;
  queueSave(g.id, { watchStage: stage });
  redraw();
}

function bindWatch(g) {
  const redraw = () => renderScorer(g.id);
  view.querySelector("#watch-start")?.addEventListener("click", () => setStage(g, STAGES[0].key, redraw));
  view.querySelector("#watch-stop")?.addEventListener("click", () => setStage(g, null, redraw));
  view.querySelectorAll("[data-watch]").forEach((el) => {
    const key = el.dataset.watch;
    el.addEventListener("change", () => {
      let v = el.value.trim();
      if (key === "targetCurrency") v = el.value = v.toUpperCase();
      if (el.type === "number") v = v === "" ? null : Number(v);
      if (v === "") v = null;
      if (key === "watchStage" && !v) return;
      const patch = { [key]: v };
      Object.assign(g, patch);
      queueSave(g.id, patch);
      if (key === "campaignUrl") renderScorer(g.id);
    });
  });
}

// ---------- watchlist ----------

// Null until the owner toggles Decided this session; until then it opens when a Decided game has a hint.
let decidedOpen = null;
const todayIso = () => new Date().toLocaleDateString("en-CA"); // local YYYY-MM-DD

function priceLabel(g) {
  if (g.targetPrice == null) return "";
  const currency = targetCurrency(g);
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(g.targetPrice);
  } catch {
    return `${g.targetPrice} ${currency}`;
  }
}

function renderWatchlist() {
  const list = sortWatchlist(state.games);
  const active = list.filter((g) => !isDecided(g));
  const decided = list.filter(isDecided);
  const today = todayIso();
  const openDecided = decidedOpen ?? decided.some((g) => rowHints(g, today).length > 0);
  view.innerHTML = `
    <h1>Watchlist</h1>
    ${list.length ? "" : `<p class="empty">No watched games. Open a game and choose Start watching.</p>`}
    <ul class="list" id="watch-active">${active.map((g) => watchRowHtml(g, today)).join("")}</ul>
    ${decided.length ? `<details class="decided" ${openDecided ? "open" : ""}><summary>Decided (${decided.length})</summary>
      <ul class="list">${decided.map((g) => watchRowHtml(g, today)).join("")}</ul></details>` : ""}`;
  // Opening it from the markup fires a toggle too; only the owner's toggles are remembered.
  view.querySelector(".decided")?.addEventListener("toggle", (e) => {
    if (decidedOpen != null || e.target.open !== openDecided) decidedOpen = e.target.open;
  });

  // Same saves as the game page: a stage change re-sorts the list, a price doesn't.
  view.querySelectorAll(".watch-row").forEach((row) => {
    const g = byId(Number(row.dataset.id));
    row.querySelector("[data-w=stage]").addEventListener("change", (e) => setStage(g, e.target.value, renderWatchlist));
    row.querySelectorAll("[data-hint]").forEach((b) => b.addEventListener("click", () => tapHint(b.dataset.hint, Number(row.dataset.id))));
    row.querySelector("[data-w=price]").addEventListener("change", (e) => {
      const v = e.target.value.trim() === "" ? null : Number(e.target.value);
      const patch = { targetPrice: v };
      Object.assign(g, patch);
      queueSave(g.id, patch);
      row.querySelector(".details").textContent = watchDetails(g);
    });
  });
}

/** A row's hints; a new prediction is only worth offering when the server can make one. */
const rowHints = (g, today) => watchHints(g, today).filter((h) => h.kind !== "repredict" || state.claude.configured);

/** Act on a hint's button. The game is looked up at tap time, so a reload since the render can't leave it stale. */
function tapHint(kind, id) {
  const g = byId(id);
  if (!g) return;
  if (kind === "campaignEnded") return setStage(g, "awaiting", renderWatchlist);
  if (kind === "deliveryPassed") return setStage(g, "delivered", renderWatchlist);
  if (kind === "owned") {
    const score = watchHints(g, todayIso()).some((h) => h.kind === "owned" && h.score);
    if (score) return setStage(g, null, () => (location.hash = `#/g/${g.id}`));
    setStage(g, null, renderWatchlist);
    toast(`Stopped watching ${g.name}. It's in Games now.`);
  }
}

function hintHtml(g, h) {
  const action = h.kind === "repredict"
    ? `<a class="btn" href="#/predict/game/${g.id}">${esc(h.button)}</a>`
    : `<button class="btn" type="button" data-hint="${h.kind}">${esc(h.button)}</button>`;
  return `<div class="notice"><span>${esc(h.text)}</span>${action}</div>`;
}

/** "· Oct 2027 · $45.00": the row details after the stage. */
function watchDetails(g) {
  const parts = [monthLabel(g.deliveryEst), priceLabel(g)].filter(Boolean);
  return parts.length ? `· ${parts.join(" · ")}` : "";
}

function watchRowHtml(g, today) {
  const meta = `<span class="stage">${esc(STAGE_LABELS[g.watchStage])}</span><span class="details">${esc(watchDetails(g))}</span>`;
  const badge = g.predictedScore != null
    ? `<div class="num">${formatNumber(g.predictedScore)}</div><div class="lbl">predicted</div>`
    : `<div class="num old">—</div><div class="lbl">predicted</div>`;
  return `<li class="watch-row" data-id="${g.id}">
    <a class="game-row" href="#/g/${g.id}">
      ${thumbHtml(g)}
      <div class="info"><div class="name">${esc(g.name)}</div><div class="meta">${meta}</div></div>
      <div class="score-badge predicted">${badge}</div>
    </a>
    <div class="watch-edit">
      <select data-w="stage" aria-label="Watch stage for ${esc(g.name)}">${STAGES.map((s) =>
        `<option value="${s.key}" ${g.watchStage === s.key ? "selected" : ""}>${esc(s.label)}</option>`).join("")}</select>
      <label class="price"><input type="number" data-w="price" min="0" step="0.01" inputmode="decimal" placeholder="Target"
        aria-label="Target price for ${esc(g.name)}" value="${g.targetPrice ?? ""}"><span>${esc(targetCurrency(g))}</span></label>
    </div>
    ${rowHints(g, today).map((h) => hintHtml(g, h)).join("")}
  </li>`;
}

// ---------- outside links ----------

const DICE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3"/><circle class="dot" cx="9" cy="9" r="1.3"/><circle class="dot" cx="15" cy="15" r="1.3"/><circle class="dot" cx="15" cy="9" r="1.3"/><circle class="dot" cx="9" cy="15" r="1.3"/></svg>`;
const TAG_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z"/><circle class="dot" cx="8" cy="8" r="1.5"/></svg>`;

/** Full-width outline buttons to the game on BGG and its prices on Board Game Oracle. */
function gameLinksHtml(bggId, name) {
  const links = [];
  if (bggId) links.push(`<a class="btn outline" href="${esc(bggUrl(bggId))}" target="_blank" rel="noopener">${DICE_ICON}<span>Open on BGG</span></a>`);
  if (name) links.push(`<a class="btn outline" href="${esc(bgoSearchUrl(name))}" target="_blank" rel="noopener">${TAG_ICON}<span>Prices on Board Game Oracle</span></a>`);
  return links.length ? `<div class="link-stack">${links.join("")}</div>` : "";
}

// ---------- discover ----------

const CLEAR_BUTTON = `<button class="search-clear" type="button" aria-label="Clear search" hidden>
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg></button>`;

/**
 * Wires the X inside a .search-box: shown only while there is text, and
 * clearing goes through the input's own "input" handler so results reset.
 */
function bindClearButton(input) {
  const btn = input.parentElement.querySelector(".search-clear");
  const sync = () => (btn.hidden = !input.value);
  input.addEventListener("input", sync);
  // Keep focus (and the phone keyboard) in the input instead of on the button.
  btn.addEventListener("pointerdown", (e) => e.preventDefault());
  btn.addEventListener("click", () => {
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
  });
  sync();
}

/** Discover's BGG search: one request in flight, and only the newest query waits behind it. Shared across renders. */
const searchBggLatest = latestOnly((q) => api.get(`/api/bgg/search?q=${encodeURIComponent(q)}`));

/**
 * Add and Predicted in one screen: with an empty search box it lists every
 * prediction; while typing it shows matching predictions, then BGG results.
 */
async function renderDiscover() {
  const bggOn = state.bgg.configured;
  view.innerHTML = `
    <h1>Discover</h1>
    <div class="toolbar">
      <div class="search-box">
        <input type="search" id="dq" placeholder="${bggOn ? "Search BGG and predictions" : "Search predictions"}"
          value="${esc(prefs.discoverQ)}" aria-label="${bggOn ? "Search BoardGameGeek and your predictions" : "Search your predictions"}">
        ${CLEAR_BUTTON}
      </div>
      <label class="toggle"><input type="checkbox" id="mwatch"> Watch instead of score</label>
    </div>
    ${bggOn ? "" : `<p class="notice">BGG search is off because the server has no BGG_TOKEN. You can still add games by name.</p>`}
    <section id="recsec" ${recommendationsOn() ? "" : "hidden"}>
      <div class="sec-head"><h2>Recommended for you</h2><button class="btn small-btn" id="rec-refresh" type="button">Refresh</button></div>
      <p class="small muted" id="rec-when"></p>
      <ul class="list" id="recs"><li class="empty">Loading…</li></ul>
    </section>
    <section id="predsec">
      <div class="sec-head"><h2 id="phead"></h2>
        <select id="psort" aria-label="Sort predictions">
          ${PRED_SORTS.map(([v, l]) => `<option value="${v}" ${prefs.predSort === v ? "selected" : ""}>${l}</option>`).join("")}
        </select>
      </div>
      <ul class="list" id="preds"><li class="empty">Loading…</li></ul>
    </section>
    <section id="bggsec" hidden>
      <h2>BoardGameGeek</h2>
      <ul class="list" id="results"></ul>
    </section>
    <details class="add-name"><summary>${bggOn ? "Not on BGG? Add by name" : "Add by name"}</summary>
      <form id="manual">
        <label class="field"><span>Name</span><input type="text" id="mname" required></label>
        <label class="field"><span>Type</span><select id="mtype"><option>Base</option><option>Expansion</option></select></label>
        <button class="btn primary" type="submit">Add game</button>
      </form>
    </details>`;
  if (!bggOn) view.querySelector(".add-name").open = true;

  // A watched game starts at the first stage, Campaign live.
  const watch = () => (view.querySelector("#mwatch").checked ? { watchStage: STAGES[0].key } : {});
  const here = location.hash;
  const results = view.querySelector("#results");
  let all = null;
  let loadError = "";

  const fill = () => {
    const q = prefs.discoverQ.trim();
    const searching = bggOn && q.length >= 2;
    const matches = all && sortPredictions(all.filter((p) => !q || predName(p).toLowerCase().includes(q.toLowerCase())), prefs.predSort);
    view.querySelector("#phead").innerHTML = `${q ? "Your predictions" : "Predictions"}${matches ? ` <span class="muted small">${matches.length}</span>` : ""}`;
    view.querySelector("#preds").innerHTML = loadError
      ? `<li class="empty">${esc(loadError)}</li>`
      : !matches
        ? `<li class="empty">Loading…</li>`
        : matches.length
          ? matches.map(predRowHtml).join("")
          : `<li class="empty">${all.length ? "No predictions match." : state.claude.configured ? "No predictions yet. Search for a game above and tap Predict." : "No predictions yet."}</li>`;
    // While BGG results are showing, an empty predictions section is just noise.
    view.querySelector("#predsec").hidden = searching && matches?.length === 0;
    view.querySelector("#bggsec").hidden = !searching;
    // Searching is for finding one game; the recommendations wait until the box is empty.
    view.querySelector("#recsec").hidden = !recommendationsOn() || !!q;
  };

  let timer;
  let seq = 0;
  const searchBgg = () => {
    clearTimeout(timer);
    const q = prefs.discoverQ.trim();
    if (!bggOn || q.length < 2) {
      seq++;
      searchBggLatest.drop();
      results.innerHTML = "";
      return;
    }
    timer = setTimeout(async () => {
      const mine = ++seq;
      results.innerHTML = `<li class="empty">Searching…</li>`;
      try {
        const rows = await searchBggLatest(q);
        if (rows === SUPERSEDED || mine !== seq) return;
        const shown = rows.filter((r) => !isHiddenType(r.type, state.settings));
        // The server knows a game this page's state lacks (added elsewhere), so fetch the state again.
        if (shown.some((r) => r.inList && !state.games.some((g) => g.bggId === r.bggId))) refresh({ force: true });
        results.innerHTML = shown.length
          ? shown.map((r) => `<li><div class="game-row">
              <div class="info"><div class="name">${esc(r.name)}${r.type === "Expansion" ? '<span class="tag">Exp</span>' : ""}</div>
              <div class="meta">${r.year ?? ""}</div></div>
              ${predictLinkHtml(r)}
              ${discoverAction(r)}
            </div></li>`).join("")
          : `<li class="empty">No matches on BGG.</li>`;
      } catch (err) {
        if (mine === seq) results.innerHTML = `<li class="empty">${esc(err.message)}</li>`;
      }
    }, 450);
  };

  view.querySelector("#dq").addEventListener("input", (e) => {
    prefs.discoverQ = e.target.value;
    savePrefs();
    fill();
    searchBgg();
  });
  bindClearButton(view.querySelector("#dq"));
  view.querySelector("#psort").addEventListener("change", (e) => {
    prefs.predSort = e.target.value;
    savePrefs();
    fill();
  });
  view.querySelector("#manual").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = view.querySelector("#mname").value.trim();
    if (!name) return;
    try {
      const g = await api.post("/api/games", { name, type: view.querySelector("#mtype").value, ...watch() });
      state.games.push(g);
      location.hash = `#/g/${g.id}`;
    } catch (err) {
      toast(err.message, 5000);
    }
  });
  results.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-add]");
    if (!b) return;
    b.disabled = true;
    b.textContent = "Adding…";
    try {
      const g = await api.post("/api/games/from-bgg", { bggId: Number(b.dataset.add), ...watch() });
      if (!byId(g.id)) state.games.push(g);
      location.hash = `#/g/${g.id}`;
    } catch (err) {
      b.disabled = false;
      b.textContent = "Add";
      toast(err.message, 5000);
    }
  });

  fill();
  searchBgg();
  bindRecommendations(view.querySelector("#recsec"));
  try {
    all = await api.get("/api/predictions/latest");
  } catch (e) {
    loadError = e.message;
  }
  if (location.hash === here) fill();
}

// ---------- recommendations ----------

const recommendationsOn = () => state.claude.configured && state.bgg.configured;
const recPoll = sharedPoll(15000);

/** Loads the picks into a Discover section (or a Settings card) and keeps them fresh while a run is going. */
async function bindRecommendations(sec, { onChange } = {}) {
  const me = {};
  recPoll.claim(me);
  const live = () => view.contains(sec);
  const list = sec.querySelector("#recs");
  const when = sec.querySelector("#rec-when");
  const refresh = sec.querySelector("#rec-refresh");
  let data = null;

  const draw = () => {
    if (!live()) return;
    const running = data?.running;
    refresh.disabled = !!running;
    refresh.dataset.label ??= refresh.textContent;
    refresh.textContent = running ? "Refreshing…" : refresh.dataset.label;
    when.innerHTML = data ? recWhenHtml(data) : "";
    list.innerHTML = !data
      ? `<li class="empty">Loading…</li>`
      : data.picks.length
        ? data.picks.map(recRowHtml).join("")
        : `<li class="empty">${running ? "Claude is picking games for you. This takes 10–20 minutes." : data.run ? "Nothing left from the last refresh. Refresh for a new set." : "No recommendations yet. Tap Refresh, or wait for the scheduled run."}</li>`;
    onChange?.(data);
  };
  const load = async () => {
    try {
      data = await api.get("/api/recommendations");
    } catch (err) {
      if (!live()) return recPoll.stop(me);
      if (!data) list.innerHTML = `<li class="empty">${esc(err.message)}</li>`;
      return;
    }
    if (!live()) return recPoll.stop(me);
    draw();
    data.running ? recPoll.start(me, load) : recPoll.stop(me);
  };

  refresh.addEventListener("click", async () => {
    refresh.disabled = true;
    try {
      data = await api.post("/api/recommendations/refresh", {});
      if (!live()) return;
      draw();
      recPoll.start(me, load);
    } catch (err) {
      refresh.disabled = false;
      toast(err.message, 5000);
    }
  });
  list.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-dismiss]");
    if (!b) return;
    const bggId = Number(b.dataset.dismiss);
    const pick = data.picks.find((p) => p.bggId === bggId);
    b.disabled = true;
    try {
      await api.post("/api/recommendations/dismissed", { bggId, name: pick.name });
      data.picks = data.picks.filter((p) => p.bggId !== bggId);
      draw();
      toast(`${pick.name} won't be recommended again. Undo under Settings.`);
    } catch (err) {
      b.disabled = false;
      toast(err.message, 5000);
    }
  });
  await load();
}

function recWhenHtml(d) {
  const parts = [];
  if (d.running) parts.push("Refreshing now");
  else if (d.run) parts.push(`Updated ${dateLabel(d.run.finishedAt)}`);
  if (d.lastRun?.status === "failed" && !d.running) parts.push(`<span class="tag warn">Last refresh failed</span> ${esc(d.lastRun.error || "")}`);
  if (d.nextRunAt) parts.push(`next ${dateLabel(d.nextRunAt)}`);
  else if (d.paused) parts.push(`<span class="tag warn">Scheduled runs are paused after 2 failed runs in a row.</span> Refresh to try again; a successful run resumes the schedule.`);
  else parts.push("scheduled runs are off");
  return parts.join(" · ");
}

function recRowHtml(p) {
  const details = [p.year, p.type === "Expansion" ? "expansion" : "", p.confidence ? `${p.confidence} confidence` : ""].filter(Boolean).join(" · ");
  return `<li class="rec"><a class="game-row rec-row" href="${predictHref(null, p.bggId, p.name)}">
    ${thumbHtml(p)}
    <div class="info"><div class="name">${esc(p.name)}</div>
      <div class="meta"><span class="details">${esc(details)}</span></div>
      <div class="reason">${esc(p.reason)}</div></div>
    <div class="score-badge">${p.final != null ? `<div class="num predicted">${formatNumber(p.final)}</div><div class="lbl">predicted</div>` : `<div class="num old">—</div>`}</div>
  </a><div class="rec-actions"><button class="btn small-btn" type="button" data-dismiss="${p.bggId}">Not interested</button></div></li>`;
}

// ---------- summary ----------

function renderSummary() {
  const { games, scored, old: o, new: n } = summaryStats(state.games, state.settings);
  const pct = (x) => (x == null ? "—" : `${Math.round(x * 100)}%`);
  const rows = [
    ["Games", o.n, n.n, ""],
    ["Mean", formatNumber(o.mean, 2), formatNumber(n.mean, 2), "~7.0"],
    ["Median", formatNumber(o.median, 2), formatNumber(n.median, 2), "~7.0"],
    ["Std. dev.", formatNumber(o.sd, 2), formatNumber(n.sd, 2), "wider than old"],
    ["9.0 or above", pct(o.pct9), pct(n.pct9), "~5%"],
    ["8.0–8.9", pct(o.pct8), pct(n.pct8), "well under old"],
    ["Below 6.0", pct(o.pctBelow6), pct(n.pctBelow6), "real use of 4–6"],
  ];
  const max = Math.max(1, ...(o.histogram || []).map(([, c]) => c), ...(n.histogram || []).map(([, c]) => c));
  const hist = Array.from({ length: 10 }, (_, i) => {
    const s = 10 - i;
    const oc = o.histogram?.[i]?.[1] ?? 0;
    const nc = n.histogram?.[i]?.[1] ?? 0;
    return `<div class="s">${s}</div><div class="bars">
      <div class="bar old" title="Old: ${oc} games at ${s}">${oc ? `<span style="width:${(oc / max) * 85}%"></span>` : ""}${oc || ""}</div>
      <div class="bar new" title="New: ${nc} games at ${s}">${nc ? `<span style="width:${(nc / max) * 85}%"></span>` : ""}${nc || ""}</div>
    </div>`;
  }).join("");
  const changes = scored
    .filter((g) => g.oldRating != null)
    .map((g) => ({ g, d: final(g) - g.oldRating }))
    .sort((a, b) => Math.abs(b.d) - Math.abs(a.d))
    .slice(0, 10);

  view.innerHTML = `
    <h1>Summary</h1>
    <p class="muted small">Old ratings are the spreadsheet baseline. New scores count fully scored games only (${scored.length} of ${games.length}); predicted scores never count${state.settings.hideExpansions ? ". Expansions are hidden" : ""}.</p>
    <table>
      <thead><tr><th>Metric</th><th class="num">Old</th><th class="num">New</th><th>Target</th></tr></thead>
      <tbody>${rows.map(([m, a, b, t]) => `<tr><td>${m}</td><td class="num">${a ?? "—"}</td><td class="num">${b ?? "—"}</td><td class="muted small">${t}</td></tr>`).join("")}</tbody>
    </table>
    <h2>Distribution</h2>
    <div class="legend"><span><i style="background:var(--series-old)"></i>Old ratings</span><span><i style="background:var(--series-new)"></i>New scores</span></div>
    <div class="hist" role="img" aria-label="Count of games at each rounded score, old ratings versus new scores">${hist}</div>
    ${changes.length ? `<h2>Biggest changes vs old</h2>
      <table><tbody>${changes.map(({ g, d }) => `<tr><td><a href="#/g/${g.id}">${esc(g.name)}</a></td>
        <td class="num">${formatNumber(g.oldRating)} → ${formatNumber(final(g))}</td><td class="num">${d > 0 ? "+" : ""}${formatNumber(d)}</td></tr>`).join("")}</tbody></table>` : ""}`;
}

// ---------- settings ----------

// One watcher follows a running BGG sync wherever the owner is, and fetches the state again when it
// finishes, with a result or an error (a failed sync may already have saved the collection).
let syncPoll;
let syncSeen = null;

/** Show the sync job on Settings, if Settings is open. */
function paintSync(job) {
  const btn = view.querySelector("#sync");
  const el = view.querySelector("#syncstate");
  if (!btn || !el) return;
  btn.disabled = job.running || !state.bgg.username;
  if (job.running) el.textContent = `${job.phase}${job.total ? ` (${job.done}/${job.total})` : ""}…`;
  else if (job.error) el.innerHTML = `<span class="tag warn">Sync failed</span> ${esc(job.error)}`;
  else if (job.result) el.textContent = `Last sync: ${job.result.collection} items, ${job.result.added} new, ${job.result.updated} updated, ${job.result.linked} linked, ${job.result.enriched} detailed.`;
  else el.textContent = "";
}

async function checkSync() {
  clearTimeout(syncPoll);
  let job;
  try {
    job = await api.get("/api/bgg/sync");
  } catch {
    return; // server unreachable; the next resume or Settings visit looks again
  }
  paintSync(job);
  const step = syncStep(syncSeen, job);
  syncSeen = step.seen;
  clearTimeout(syncPoll); // another check may have scheduled one while this one waited
  if (job.running && !document.hidden) syncPoll = setTimeout(checkSync, 2000);
  if (step.finished) {
    if (!location.hash.startsWith("#/settings")) toast(syncToast(job), 5000);
    refresh({ force: true });
  }
}

/** Start a BGG sync and follow it. */
async function startSync() {
  const job = await api.post("/api/bgg/sync", {});
  paintSync(job);
  syncSeen = syncStep(syncSeen, job).seen;
  clearTimeout(syncPoll);
  syncPoll = setTimeout(checkSync, 1500);
}

function renderSettings() {
  const s = state.settings;
  view.innerHTML = `
    <h1>Settings</h1>
    <section class="card">
      <h2 style="margin-top:0">Display</h2>
      <label class="toggle"><input type="checkbox" id="hideexp" ${s.hideExpansions ? "checked" : ""}> Hide expansions</label>
      <p class="small muted">Hides expansions from the game list, Summary, BGG search and the Claude export. Their scores are kept.</p>
      <label class="toggle"><input type="checkbox" id="incwatch" ${s.includeWatching ? "checked" : ""}> Include watched games in the list and Claude export</label>
      <p class="small muted">Watched games show their predicted score, labeled <i>predicted</i>. The Claude export lists them in their own section. Summary statistics never use predicted scores.</p>
    </section>
    <section class="card">
      <h2 style="margin-top:0">Weights</h2>
      <p class="muted small">Points out of 100. Every score updates when you save.</p>
      <form id="wform">
        ${CRITERIA.map((c) => `<label class="field"><span>${esc(c.name)}</span>
          <input type="number" min="0" step="1" inputmode="numeric" name="${c.key}" value="${s.weights[c.key]}"></label>`).join("")}
        <label class="field"><span>Stretch factor</span>
          <input type="number" min="0.1" max="5" step="0.05" inputmode="decimal" name="stretch" value="${s.stretch}"></label>
        <p class="small muted">New score = 5 + (weighted average − 5) × stretch, kept within 0–10. 1.0 means no stretch.</p>
        <p id="wtotal" class="small"></p>
        <button class="btn primary" type="submit">Save weights</button>
      </form>
    </section>
    <section class="card">
      <h2 style="margin-top:0">BoardGameGeek</h2>
      ${state.bgg.configured
        ? `<p class="small">Syncs status, plays, your BGG rating and game details for <b>${esc(state.bgg.username || "(no BGG_USERNAME set)")}</b>. Your rubric scores and notes are never changed by a sync.</p>
           <div class="btn-row"><button class="btn primary" id="sync" ${state.bgg.username ? "" : "disabled"}>Sync from BGG</button></div>
           <p id="syncstate" class="small muted"></p>`
        : `<p class="notice">Set BGG_TOKEN and BGG_USERNAME in the server's .env file to turn on search and sync.</p>`}
    </section>
    ${claudeSettingsHtml()}
    <section class="card">
      <h2 style="margin-top:0">Your data</h2>
      <p class="small muted">Everything lives in one database on your server, with a daily backup copy kept there.</p>
      <div class="btn-row">
        <a class="btn" href="/api/export" download>Export JSON</a>
        <a class="btn" href="/api/watchlist" download="tablescore-watchlist.json">Export watchlist</a>
        <button class="btn" id="copy">Copy scores for Claude</button>
      </div>
    </section>`;

  const form = view.querySelector("#wform");
  const total = () => {
    const t = weightTotal(Object.fromEntries(CRITERIA.map((c) => [c.key, Number(form[c.key].value)])));
    view.querySelector("#wtotal").innerHTML = t === 100 ? `Total ${t}.` : `<span class="tag warn">Total ${t}, should be 100</span>`;
    return t;
  };
  total();
  form.addEventListener("input", total);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const problem = weightsProblem(Object.fromEntries(CRITERIA.map((c) => [c.key, Number(form[c.key].value)])));
    if (problem) return toast(problem, 5000);
    if (total() !== 100 && !confirm("Weights don't total 100. Scores still work as a weighted average. Save anyway?")) return;
    try {
      state.settings = await api.put("/api/settings", {
        weights: Object.fromEntries(CRITERIA.map((c) => [c.key, Number(form[c.key].value)])),
        stretch: Number(form.stretch.value),
      });
      paintUpdateButtons();
      toast("Weights saved");
    } catch (err) {
      toast(err.message, 5000);
    }
  });

  view.querySelector("#copy").addEventListener("click", copyForClaude);
  bindClaudeSettings();
  view.querySelector("#hideexp").addEventListener("change", async (e) => {
    try {
      state.settings = await api.put("/api/settings", { hideExpansions: e.target.checked });
      paintUpdateButtons();
      toast(state.settings.hideExpansions ? "Expansions hidden" : "Expansions shown");
    } catch (err) {
      e.target.checked = !e.target.checked;
      toast(`Couldn't save: ${err.message}`, 5000);
    }
  });

  view.querySelector("#incwatch").addEventListener("change", async (e) => {
    try {
      state.settings = await api.put("/api/settings", { includeWatching: e.target.checked });
      paintUpdateButtons();
      toast(state.settings.includeWatching ? "Watched games shown" : "Watched games hidden");
    } catch (err) {
      e.target.checked = !e.target.checked;
      toast(`Couldn't save: ${err.message}`, 5000);
    }
  });

  const syncBtn = view.querySelector("#sync");
  if (!syncBtn) return;
  syncBtn.addEventListener("click", async () => {
    try {
      await startSync();
    } catch (err) {
      toast(err.message, 5000);
    }
  });
  checkSync();
}

async function copyForClaude() {
  const { text, scored, rest, watching } = claudeExport(state.games, state.settings);
  await copyText(text);
  toast(`Copied ${scored} scored and ${rest} other games${watching ? `, plus ${watching} watched (predicted)` : ""}`);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = Object.assign(document.createElement("textarea"), { value: text });
    document.body.append(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
}

// ---------- Claude predictions ----------

/** The Predict button for a BGG search result: not for a game already scored. */
function predictLinkHtml(r) {
  if (!state.claude.configured) return "";
  const g = state.games.find((x) => x.bggId === r.bggId);
  if (g && final(g) != null) return "";
  return `<a class="btn" href="${predictHref(g, r.bggId, r.name)}">Predict</a>`;
}

/** Open for a BGG search result already in the list, Add otherwise; a plain tag until the state has the game. */
function discoverAction(r) {
  if (!r.inList) return `<button class="btn primary" data-add="${r.bggId}">Add</button>`;
  const g = state.games.find((x) => x.bggId === r.bggId);
  return g ? `<a class="btn" href="#/g/${g.id}">Open</a>` : `<span class="tag">In list</span>`;
}

function predictHref(g, bggId, name) {
  return g ? `#/predict/game/${g.id}` : `#/predict/bgg/${bggId}?name=${encodeURIComponent(name || "")}`;
}

/** The prediction page for a game in the list or a BGG game that isn't. */
let predictPoll;
let predictBack = null;
async function renderPrediction(kind, id, name) {
  clearTimeout(predictPoll);
  const game = kind === "game" ? byId(id) : state.games.find((g) => g.bggId === id);
  if (kind === "bgg" && game) return void location.replace(`#/predict/game/${game.id}`);
  if (kind === "game" && !game) {
    view.innerHTML = `<p class="empty">That game isn't in your list. <a href="#/">Back to games</a></p>`;
    return;
  }
  const label = game?.name || name || `BGG game ${id}`;
  const back = predictBack || (game ? `#/g/${game.id}` : "#/discover");
  const query = game ? `gameId=${game.id}` : `bggId=${id}`;
  const bggId = game ? game.bggId : id;
  view.innerHTML = `
    <header class="score-head">
      <a class="back" href="${back}" aria-label="Back">‹</a>
      <div class="title"><div class="name">${esc(label)}</div><div class="save-state">Claude prediction</div></div>
      <div class="final" id="pfinal"></div>
    </header>
    <div id="pbody"><p class="empty">Loading…</p></div>`;
  const here = location.hash;
  const body = view.querySelector("#pbody");

  let shown = [];
  const paint = (list) => {
    if (location.hash !== here) return;
    shown = list;
    const [latest, ...older] = list;
    const use = game ? predictionToUse(game, latest) : null;
    const scored = game && final(game) != null;
    const running = latest?.status === "running";
    const canPredict = state.claude.configured && !scored && !running;
    view.querySelector("#pfinal").innerHTML = latest?.status === "done"
      ? `<div class="num predicted">${formatNumber(latest.final)}</div><div class="lbl">predicted</div>`
      : "";
    body.innerHTML = `
      ${!state.claude.configured ? `<p class="notice">Predictions are off because the server has no ANTHROPIC_API_KEY.</p>` : ""}
      ${scored ? `<p class="notice">You've scored this game (${formatNumber(final(game))}), so there's nothing left to predict.</p>` : ""}
      ${running ? `<section class="card"><p><b>Claude is working on it.</b> This usually takes under a minute. You can leave this page; the prediction is saved when it's done.</p></section>` : ""}
      ${latest && !running ? predictionCardHtml(latest, game) : ""}
      ${!latest ? `<p class="small muted">Claude compares this game with every game you've scored, your taste profile and BGG's details, searches the web if it needs to, and predicts each of the seven criteria. The final score uses your weights.</p>` : ""}
      ${gameLinksHtml(bggId, game?.name || name)}
      ${use != null ? `<div class="btn-row"><button class="btn" id="use-prediction" type="button">Use ${formatNumber(use)} as the Predicted score${game.predictedScore != null ? ` (now ${formatNumber(game.predictedScore)})` : ""}</button></div>` : ""}
      ${canPredict ? `<div class="btn-row"><button class="btn primary" id="predict" type="button">${latest ? "Predict again" : "Predict my score"}</button></div>` : ""}
      ${!game && latest?.status === "done" ? `<div class="btn-row">
          <button class="btn" type="button" data-add-as="list">Add to list</button>
          <button class="btn" type="button" data-add-as="watch">Add to watchlist</button>
        </div>` : ""}
      ${older.length ? `<details class="card"><summary>Earlier predictions (${older.length})</summary>
          <ul class="plain">${older.map((p) => `<li>${esc(dateLabel(p.createdAt))}: ${p.status === "done" ? `<b>${formatNumber(p.final)}</b> (${esc(p.confidence)} confidence)` : `<span class="muted">${esc(p.status)}${p.error ? `: ${esc(p.error)}` : ""}</span>`}</li>`).join("")}</ul>
        </details>` : ""}`;
    body.querySelector("#predict")?.addEventListener("click", start);
    body.querySelector("#use-prediction")?.addEventListener("click", () => usePrediction(use));
    body.querySelectorAll("[data-add-as]").forEach((b) => b.addEventListener("click", () => addPredicted(b, id)));
    if (running) predictPoll = setTimeout(load, 3000);
  };

  const load = async () => {
    try {
      const list = await api.get(`/api/predictions?${query}`);
      // A finished job may have filled a watched game's predicted score.
      if (list[0] && list[0].status !== "running" && body.dataset.wasRunning) await reload();
      body.dataset.wasRunning = list[0]?.status === "running" ? "1" : "";
      paint(list);
    } catch (e) {
      if (location.hash === here) body.innerHTML = `<p class="empty">${esc(e.message)}</p>`;
    }
  };

  // The owner's own Predicted score stays until they choose a prediction over it.
  function usePrediction(score) {
    game.predictedScore = score;
    queueSave(game.id, { predictedScore: score });
    paint(shown);
    toast(`Predicted score is now ${formatNumber(score)}.`);
  }

  async function start(e) {
    e.target.disabled = true;
    try {
      await api.post("/api/predictions", game ? { gameId: game.id } : { bggId: id, name: label });
      await load();
    } catch (err) {
      e.target.disabled = false;
      toast(err.message, 5000);
    }
  }

  await load();
}

const PRED_SORTS = [["recent", "Recent"], ["score", "Score"], ["name", "Name"]];

/** The list's name for the game, which can be renamed after the prediction. */
const predName = (p) => (p.gameId && byId(p.gameId)?.name) || p.name;

function sortPredictions(list, sort) {
  const byName = (a, b) => predName(a).localeCompare(predName(b));
  const sorters = {
    recent: (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id,
    score: (a, b) => (b.final ?? -1) - (a.final ?? -1) || byName(a, b),
    name: byName,
  };
  return list.sort(sorters[sort] || sorters.recent);
}

function predRowHtml(p) {
  const g = p.gameId ? byId(p.gameId) : null;
  const mine = g ? final(g) : null;
  const avoid = p.avoidTheme || g?.avoidTheme;
  const tags = [
    p.running ? `<span class="tag">Running</span>` : "",
    p.status === "failed" ? `<span class="tag warn">Failed</span>` : "",
    avoid ? `<span class="tag danger">Avoid</span>` : "",
  ].join("");
  const details = [
    mine != null ? `you scored ${formatNumber(mine)}` : "",
    dateLabel(p.createdAt),
    p.count > 1 ? `${p.count} predictions` : "",
    p.status === "done" ? `${p.confidence} confidence` : "",
  ].filter(Boolean).join(" · ");
  const badge = p.status === "done"
    ? `<div class="num predicted">${formatNumber(p.final)}</div><div class="lbl">predicted</div>`
    : `<div class="num old">—</div>`;
  // A game in the list may have no photo yet; the prediction keeps BGG's.
  const inner = `${thumbHtml({ thumbnail: g?.thumbnail || p.thumbnail })}
    <div class="info"><div class="name">${esc(predName(p))}</div>
      <div class="meta">${tags ? `<span class="tags">${tags}</span>` : ""}<span class="details">${tags ? "· " : ""}${esc(details)}</span></div></div>
    <div class="score-badge">${badge}</div>`;
  // A game deleted from the list with no BGG ID has no prediction page left.
  const href = g || p.bggId ? predictHref(g, p.bggId, p.name) : null;
  return `<li class="${avoid ? "avoid" : ""}">${href ? `<a class="game-row" href="${href}">${inner}</a>` : `<div class="game-row">${inner}</div>`}</li>`;
}

async function addPredicted(b, bggId) {
  b.disabled = true;
  try {
    const g = await api.post("/api/games/from-bgg", { bggId, ...(b.dataset.addAs === "watch" ? { watchStage: STAGES[0].key } : {}) });
    if (!byId(g.id)) state.games.push(g);
    location.hash = `#/g/${g.id}`;
  } catch (err) {
    b.disabled = false;
    toast(err.message, 5000);
  }
}

function dateLabel(iso) {
  return iso ? new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "";
}

function predictionCardHtml(p, game) {
  if (p.status === "failed") {
    return `<p class="notice"><b>The prediction failed.</b> ${esc(p.error || "")}</p>`;
  }
  const searches = p.usage?.searches ? ` · ${p.usage.searches} web ${p.usage.searches === 1 ? "search" : "searches"}` : "";
  return `
    ${p.avoidTheme ? `<p class="notice"><b>Avoid theme.</b> ${esc(p.avoidThemeReason)}</p>` : ""}
    <section class="card">
      <p class="small muted" style="margin-top:0">${esc(dateLabel(p.createdAt))} · ${esc(p.confidence)} confidence · from ${p.scoredGames} scored games${searches}</p>
      <div class="pred-crit">${CRITERIA.map((c) => {
        const v = p.scores[c.key];
        const mine = game?.scores?.[c.key];
        return `<div class="pc-name">${esc(c.name)} <span class="muted small">${state.settings.weights[c.key]}%</span></div>
          <div class="pc-bar"><span style="width:${v * 10}%"></span></div>
          <div class="pc-val">${formatNumber(v)}${typeof mine === "number" ? ` <span class="muted small">you ${formatNumber(mine)}</span>` : ""}</div>`;
      }).join("")}</div>
      ${p.rationale ? `<p>${esc(p.rationale)}</p>` : ""}
      ${p.twoPlayer ? `<p><b>At two:</b> ${esc(p.twoPlayer)}</p>` : ""}
      ${p.sources.length ? `<details><summary>Sources (${p.sources.length})</summary><ul class="plain">${p.sources.map((s) =>
        `<li><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a></li>`).join("")}</ul></details>` : ""}
    </section>`;
}

/** The game page's prediction card: Predict for unscored games, predicted vs actual once scored. */
async function paintGamePrediction(g) {
  const box = view.querySelector("#prediction");
  if (!box || !state.claude.configured) return;
  let list;
  try {
    list = await api.get(`/api/predictions?gameId=${g.id}`);
  } catch {
    return; // the page works without it
  }
  if (!view.contains(box)) return;
  const f = final(g);
  const done = list.filter((p) => p.status === "done");
  if (f != null) {
    // Same rule as the accuracy report: the last prediction made before the first full score.
    const before = g.scoredAt ? done.find((p) => p.createdAt < g.scoredAt) : null;
    if (before) {
      const d = before.final - f;
      box.innerHTML = `<p class="small muted pred-line">Claude predicted <a href="#/predict/game/${g.id}">${formatNumber(before.final)}</a>; you scored ${formatNumber(f)} (${d > 0 ? "+" : ""}${formatNumber(d)}).</p>`;
    }
    return;
  }
  const latest = list[0];
  box.innerHTML = `<div class="btn-row pred-line">
    <a class="btn" href="#/predict/game/${g.id}">${latest?.status === "running" ? "Prediction running…" : latest?.status === "done" ? `Claude predicts ${formatNumber(latest.final)}` : "Predict my score"}</a>
  </div>`;
}

function claudeSettingsHtml() {
  if (!state.claude.configured) {
    return `<section class="card"><h2 style="margin-top:0">Claude predictions</h2>
      <p class="notice">Set ANTHROPIC_API_KEY in the server's .env file to turn on predictions.</p></section>`;
  }
  return `<section class="card">
    <h2 style="margin-top:0">Claude predictions</h2>
    <p class="small muted">Model: ${esc(state.claude.model)}. Claude reads this taste profile with every prediction, alongside your scores.</p>
    <label class="field"><span>Taste profile</span>
      <textarea id="taste" rows="8" maxlength="4000" placeholder="Who you usually play with and at what counts, what you love, what you avoid, what a game needs to land with your group…">${esc(state.settings.tasteProfile || "")}</textarea></label>
    <div class="btn-row"><button class="btn primary" id="taste-save" type="button">Save taste profile</button></div>
    <h3>Accuracy</h3>
    <div id="accuracy" class="small muted">Loading…</div>
  </section>
  ${recommendSettingsHtml()}`;
}

function recommendSettingsHtml() {
  const s = state.settings;
  if (!state.bgg.configured) {
    return `<section class="card"><h2 style="margin-top:0">Recommendations</h2>
      <p class="notice">Recommendations need BGG_TOKEN as well, to look up the games Claude nominates.</p></section>`;
  }
  return `<section class="card" id="recsec">
    <h2 style="margin-top:0">Recommendations</h2>
    <p class="small muted">Claude nominates games you don't have, each gets a prediction, and the five highest show on Discover. A run is about ${s.recommendNominees} predictions' worth of tokens, and counts toward the daily prediction cap below.</p>
    <label class="field"><span>How often</span>
      <select id="rec-freq">${RECOMMEND_FREQUENCIES.map((f) => `<option value="${f.key}" ${s.recommendFrequency === f.key ? "selected" : ""}>${f.label}</option>`).join("")}</select></label>
    <label class="field"><span>Games Claude nominates per run (5–20)</span>
      <input type="number" id="rec-count" min="5" max="20" step="1" inputmode="numeric" value="${s.recommendNominees}"></label>
    <label class="field"><span>Daily prediction cap (5–100)</span>
      <input type="number" id="rec-cap" min="5" max="100" step="1" inputmode="numeric" value="${s.dailyPredictionCap}"></label>
    <p class="small muted">The most Claude conversations started in any 24 hours: each prediction, manual or in a run, and each run's nomination counts as one. A run needs 5 left to start.</p>
    <p class="small muted" id="rec-budget"></p>
    <p class="small muted">Scheduled runs start at 4 am server time. More nominees cost more and give the top five more to choose from.</p>
    <div class="btn-row"><button class="btn primary" id="rec-refresh" type="button">Refresh now</button></div>
    <p class="small muted" id="rec-when"></p>
    <ul class="list" id="recs" hidden></ul>
    <h3>Not interested</h3>
    <div id="rec-dismissed" class="small muted">Loading…</div>
    <h3>Runs</h3>
    <div id="rec-runs" class="small muted">Loading…</div>
  </section>`;
}

/** Rough cost of a run's tokens, from the model's list prices, or null for a model without one. */
function runCost(run) {
  const u = run.usage;
  // [input, output, cache read] in $ per million tokens. Haiku 5 charges more for
  // prompts over 100K, which a run's summed usage can't show, so it uses the base rate.
  const price = /opus-5-[56]/.test(run.model) ? [4, 20, 0.2]
    : /opus/.test(run.model) ? [5, 25, 0.5]
    : /sonnet-5-[56]/.test(run.model) ? [2, 10, 0.1]
    : /sonnet-5/.test(run.model) ? [2, 10, 0.2]
    : /sonnet/.test(run.model) ? [3, 15, 0.3]
    : /haiku-5/.test(run.model) ? [0.1, 0.5, 0.01]
    : /haiku/.test(run.model) ? [1, 5, 0.1] : null;
  if (!u || !price) return null;
  const [inp, out, read] = price.map((x) => x / 1e6);
  return u.input * inp + u.cacheWrite * inp * 1.25 + u.cacheRead * read + u.output * out + u.searches * 0.01;
}

async function bindRecommendSettings() {
  const sec = view.querySelector("#recsec");
  if (!sec) return;
  const save = async (patch, msg) => {
    try {
      state.settings = await api.put("/api/settings", patch);
      toast(msg);
      loadRuns(); // the next run time changed
    } catch (err) {
      toast(`Couldn't save: ${err.message}`, 5000);
    }
  };
  sec.querySelector("#rec-freq").addEventListener("change", (e) => save({ recommendFrequency: e.target.value }, "Schedule saved"));
  sec.querySelector("#rec-count").addEventListener("change", (e) => {
    const n = Number(e.target.value);
    if (!Number.isInteger(n) || n < 5 || n > 20) return toast("Nominees must be a whole number from 5 to 20", 4000);
    save({ recommendNominees: n }, "Nominee count saved");
  });
  sec.querySelector("#rec-cap").addEventListener("change", (e) => {
    const n = Number(e.target.value);
    if (!Number.isInteger(n) || n < 5 || n > 100) return toast("The daily prediction cap must be a whole number from 5 to 100", 4000);
    save({ dailyPredictionCap: n }, "Daily prediction cap saved");
  });

  const dismissed = sec.querySelector("#rec-dismissed");
  const drawDismissed = (rows) => {
    dismissed.innerHTML = rows.length
      ? `<ul class="plain">${rows.map((d) => `<li>${esc(d.name)} <span class="muted">· ${dateLabel(d.dismissedAt)}</span> <button class="btn small-btn" type="button" data-undo="${d.bggId}">Undo</button></li>`).join("")}</ul>`
      : "Nothing dismissed. Tap Not interested on a recommendation to keep it from coming back.";
  };
  dismissed.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-undo]");
    if (!b) return;
    b.disabled = true;
    try {
      drawDismissed(await api.del(`/api/recommendations/dismissed/${b.dataset.undo}`));
    } catch (err) {
      b.disabled = false;
      toast(err.message, 5000);
    }
  });

  const runs = sec.querySelector("#rec-runs");
  const loadRuns = async () => {
    try {
      const [rows, view] = await Promise.all([api.get("/api/recommendations/runs"), api.get("/api/recommendations")]);
      sec.querySelector("#rec-when").innerHTML = recWhenHtml(view);
      const b = view.budget;
      sec.querySelector("#rec-budget").textContent =
        `Predictions in the last 24 hours: ${b.used} of ${b.cap}` + (!b.left && b.freesAt ? `. The next one frees up ${new Date(b.freesAt).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })}.` : "");
      runs.innerHTML = rows.length
        ? `<table><tbody>${rows.slice(0, 20).map((r) => {
            const cost = runCost(r);
            const shown = r.nominees.filter((n) => n.rank != null).length;
            const what = r.status === "running" ? "running" : r.status === "failed" ? `<span class="tag warn">failed</span> ${esc(r.error || "")}` : `${shown} shown, ${r.predicted} predicted, ${r.reused} reused`;
            return `<tr><td>${dateLabel(r.startedAt)}<br><span class="muted">${r.trigger === "manual" ? "refresh" : "scheduled"}</span></td>
              <td>${what}</td><td class="num">${cost != null ? `≈$${cost.toFixed(2)}` : r.usage ? `${Math.round((r.usage.input + r.usage.cacheRead + r.usage.cacheWrite) / 1000)}k in` : ""}</td></tr>`;
          }).join("")}</tbody></table>`
        : "No runs yet.";
    } catch (err) {
      runs.textContent = err.message;
    }
  };

  try {
    drawDismissed(await api.get("/api/recommendations/dismissed"));
  } catch (err) {
    dismissed.textContent = err.message;
  }
  await loadRuns();
  // Refresh now shares the Discover section's loader; the picks list stays hidden here.
  bindRecommendations(sec, { onChange: (d) => d.running || loadRuns() });
}

/** A signed figure, + for positive: how far Claude's predicted score sits above or below. */
const signed = (x, digits = 1) => (x == null ? "—" : `${x > 0 ? "+" : ""}${formatNumber(x, digits)}`);
const gamesLabel = (n) => `${n} ${n === 1 ? "game" : "games"}`;

/** Settings → Accuracy: the headline with bias, the baselines, the criterion and confidence tables, then each game. */
function accuracyHtml(acc) {
  if (!acc.n) return "No games scored after a prediction yet. Once you score a game Claude predicted, it shows up here.";
  const lean = acc.bias > 0 ? `Claude runs <b>${formatNumber(acc.bias, 2)} high</b>.`
    : acc.bias < 0 ? `Claude runs <b>${formatNumber(-acc.bias, 2)} low</b>.`
    : "Claude runs neither high nor low.";
  const { mean, bggAvg } = acc.baselines;
  const sameGames = (b) => (b.n === acc.n ? `${gamesLabel(b.n)}` : `${gamesLabel(b.n)}; Claude ${formatNumber(b.claudeMeanAbsError, 2)} on the same ${b.n}`);
  const baselines = [
    mean.n ? `<p>Guessing your average Tablescore every time: off by ${formatNumber(mean.meanAbsError, 2)} (${sameGames(mean)}).</p>` : "",
    bggAvg.n ? `<p>A straight line from BGG's average: off by ${formatNumber(bggAvg.meanAbsError, 2)} (${sameGames(bggAvg)}).</p>` : "",
  ].join("");
  const name = Object.fromEntries(CRITERIA.map((c) => [c.key, c.name]));
  return `
    <p>Off by <b>${formatNumber(acc.meanAbsError, 2)}</b> on average across ${gamesLabel(acc.n)} you scored after a prediction. ${lean}</p>
    ${baselines}
    <h4>By criterion</h4>
    <table>
      <thead><tr><th>Criterion</th><th class="num">Weight</th><th class="num">Bias</th><th class="num">Off by</th><th class="num">n</th></tr></thead>
      <tbody>${acc.criteria.map((c) => `<tr><td>${esc(name[c.key])}</td><td class="num">${state.settings.weights[c.key]}%</td>
        <td class="num">${signed(c.bias, 2)}</td><td class="num">${formatNumber(c.meanAbsError, 2)}</td><td class="num">${c.n}</td></tr>`).join("")}</tbody>
    </table>
    <h4>By confidence</h4>
    <table>
      <thead><tr><th>Confidence</th><th class="num">n</th><th class="num">Off by</th><th class="num">Bias</th></tr></thead>
      <tbody>${acc.byConfidence.map((c) => `<tr><td>${c.confidence[0].toUpperCase()}${c.confidence.slice(1)}</td>
        <td class="num">${c.n}</td><td class="num">${formatNumber(c.meanAbsError, 2)}</td><td class="num">${signed(c.bias, 2)}</td></tr>`).join("")}</tbody>
    </table>
    <h4>By game</h4>
    <table><tbody>${acc.pairs.map((x) => `<tr><td><a href="#/g/${x.gameId}">${esc(x.name)}</a></td>
      <td class="num">${formatNumber(x.predicted)} → ${formatNumber(x.actual)}</td><td class="num">${signed(x.error)}</td></tr>`).join("")}</tbody></table>`;
}

async function bindClaudeSettings() {
  const save = view.querySelector("#taste-save");
  if (!save) return;
  save.addEventListener("click", async () => {
    try {
      state.settings = await api.put("/api/settings", { tasteProfile: view.querySelector("#taste").value });
      toast("Taste profile saved");
    } catch (err) {
      toast(err.message, 5000);
    }
  });
  bindRecommendSettings();
  const box = view.querySelector("#accuracy");
  try {
    const acc = await api.get("/api/predictions/accuracy");
    box.innerHTML = accuracyHtml(acc);
  } catch (err) {
    box.textContent = err.message;
  }
}

// ---------- sheets: More and the Games list's filters ----------

const SHEET_MS = 220; // matches the .sheet-wrap transitions in app.css
let openSheet = null; // the one that is open, if any

/**
 * A sheet that slides up from the bottom: `wrap` holds a .scrim and a .sheet. It closes on the
 * scrim, Escape, or a downward drag that starts in `handle`. `button()` is the control that opens
 * it, which gets focus back; `onOpen` runs before the slide, `focus` is what gets focus.
 */
function createSheet({ wrap, handle, button, onOpen, focus }) {
  const sheet = wrap.querySelector(".sheet");
  const scrim = wrap.querySelector(".scrim");
  let hideTimer;
  const self = { isOpen: () => openSheet === self, open, close, dismiss };

  function open() {
    if (openSheet) openSheet.close();
    onOpen();
    clearTimeout(hideTimer);
    openSheet = self;
    wrap.hidden = false;
    void sheet.offsetHeight; // start the slide from the closed position
    wrap.classList.add("open");
    button()?.setAttribute("aria-expanded", "true");
    focus().focus({ preventScroll: true });
  }
  function close() {
    if (openSheet !== self) return;
    openSheet = null;
    // Clearing a drag offset lets the slide carry on from where the finger let go.
    sheet.style.transform = scrim.style.opacity = "";
    wrap.classList.remove("open");
    button()?.setAttribute("aria-expanded", "false");
    hideTimer = setTimeout(() => (wrap.hidden = true), SHEET_MS);
  }
  /** Close and give focus back to the button. */
  function dismiss() {
    close();
    button()?.focus({ preventScroll: true });
  }
  scrim.addEventListener("click", dismiss);

  // Keep Tab inside while it is open.
  wrap.addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    const stops = [...sheet.querySelectorAll("a[href], button, input")].filter((el) => !el.disabled && el.getClientRects().length);
    const [first, last] = [stops[0], stops.at(-1)];
    const at = document.activeElement;
    // A radio group is one stop, so its checked option counts as the first.
    const atFirst = at === first || at === sheet || (at.type === "radio" && at.name === first.name);
    if (e.shiftKey ? atFirst : at === last) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
  });

  // Drag the sheet down to close it. A short drag or a slow one snaps back.
  // It starts in the handle, but a quick one leaves that before it is captured, so the sheet follows it.
  let drag = null;
  handle.addEventListener("pointerdown", (e) => {
    if (openSheet !== self || (e.pointerType === "mouse" && e.button !== 0)) return;
    drag = { id: e.pointerId, y0: e.clientY, dy: 0, t: e.timeStamp, v: 0, moved: false };
  });
  sheet.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dy = Math.max(0, e.clientY - drag.y0);
    if (!drag.moved) {
      if (dy < 6) return;
      drag.moved = true;
      sheet.setPointerCapture(e.pointerId);
      wrap.classList.add("dragging");
    }
    const dt = e.timeStamp - drag.t;
    if (dt > 0) drag.v = (dy - drag.dy) / dt;
    drag.dy = dy;
    drag.t = e.timeStamp;
    sheet.style.transform = `translateY(${dy}px)`;
    scrim.style.opacity = String(Math.max(0, 1 - dy / sheet.offsetHeight));
  });
  function endDrag(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const { moved, dy, v } = drag;
    drag = null;
    if (!moved) return;
    wrap.classList.remove("dragging");
    // The release was a drag, not a tap: keep it from activating the row under the finger.
    sheet.addEventListener("click", swallowClick, { capture: true, once: true });
    setTimeout(() => sheet.removeEventListener("click", swallowClick, true), 0);
    if (e.type === "pointerup" && (dy > sheet.offsetHeight * 0.3 || v > 0.5)) dismiss();
    else sheet.style.transform = scrim.style.opacity = "";
  }
  function swallowClick(e) {
    e.preventDefault();
    e.stopPropagation();
  }
  // A mouse drag on a link would start the browser's own drag and drop instead.
  sheet.addEventListener("dragstart", (e) => e.preventDefault());
  sheet.addEventListener("pointerup", endDrag);
  sheet.addEventListener("pointercancel", endDrag);
  return self;
}
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") openSheet?.dismiss();
});

// ---------- filter panel: a sheet on a phone, a dropdown under its button on desktop ----------

const filterWrap = document.getElementById("filters");
const filterForm = document.getElementById("filter-form");
const filterSheet = createSheet({
  wrap: filterWrap,
  handle: filterWrap.querySelector(".filter-head"),
  button: () => document.getElementById("filter-open"),
  onOpen: () => {
    paintFilterForm();
    filterForm.querySelector(".filter-body").scrollTop = 0;
    placeFilters();
  },
  focus: () => filterWrap.querySelector(".sheet"),
});

/** One pill per option: radios for a single choice, checkboxes for several. */
const pills = (type, name, options) => `<div class="pills">${options
  .map(({ value, label, on }) => `<label class="chip"><input type="${type}" name="${name}" value="${esc(value)}" ${on ? "checked" : ""}>${esc(label)}</label>`)
  .join("")}</div>`;
const fieldset = (label, body) => `<fieldset><legend>${esc(label)}</legend>${body}</fieldset>`;

/** Draw the panel's controls from the current filters. */
function paintFilterForm() {
  const f = prefs.filters;
  const choice = (key) => {
    const { label, options } = CHOICE_FILTERS.find((c) => c.key === key);
    return fieldset(label, pills("radio", key, options.map((o) => ({ value: o.key, label: o.label, on: f[key] === o.key }))));
  };
  const ends = ({ key, label }) => ["from", "to"].map((end) =>
    `<input type="number" step="any" inputmode="decimal" name="${key}.${end}" value="${f.ranges[key][end] ?? ""}" placeholder="${end}" aria-label="${esc(label)}, ${end}">`);
  filterForm.querySelector(".filter-body").innerHTML = [
    choice("scoring"),
    fieldset("Status", pills("checkbox", "status", STATUSES.map((s) => ({ value: s, label: statusLabel(s), on: f.status.includes(s) })))),
    fieldset("Players", `${pills("checkbox", "players", PLAYER_COUNTS.map((n) => ({ value: n, label: playerCountLabel(n), on: f.players.includes(n) })))}
      <label class="toggle"><input type="checkbox" name="bestOnly" ${f.bestOnly ? "checked" : ""} ${f.players.length ? "" : "disabled"}> Only where it's best</label>`),
    `<div class="ranges">${RANGE_FILTERS.map((r) => {
      const [from, to] = ends(r);
      return `<div class="range" role="group" aria-label="${esc(r.label)}"><span>${esc(r.label)}${r.unit ? ` <small>(${r.unit.trim()})</small>` : ""}</span>${from}<i aria-hidden="true">–</i>${to}</div>`;
    }).join("")}</div>`,
    isHiddenType("Expansion", state.settings) ? "" : choice("type"),
    choice("avoidTheme"),
    choice("wontScore"),
  ].join("");
}

/** The filters as the panel's controls have them. */
function readFilterForm() {
  const data = new FormData(filterForm);
  const num = (name) => (data.get(name) ? Number(data.get(name)) : null);
  return cleanFilters({
    ...Object.fromEntries(CHOICE_FILTERS.map(({ key }) => [key, data.get(key) ?? prefs.filters[key]])), // Type may not be shown
    status: data.getAll("status"),
    players: data.getAll("players").map(Number),
    bestOnly: data.has("bestOnly"),
    ranges: Object.fromEntries(RANGE_FILTERS.map(({ key }) => [key, { from: num(`${key}.from`), to: num(`${key}.to`) }])),
  });
}

/** Desktop: hang the panel under its button. The phone layout ignores these. */
function placeFilters() {
  const btn = document.getElementById("filter-open")?.getBoundingClientRect();
  if (!btn) return;
  filterWrap.style.setProperty("--panel-top", `${btn.bottom + 8}px`);
  filterWrap.style.setProperty("--panel-right", `${document.documentElement.clientWidth - btn.right}px`);
}

filterForm.addEventListener("input", () => {
  setFilters(readFilterForm());
  const best = filterForm.elements.bestOnly;
  best.disabled = !prefs.filters.players.length;
  best.checked = prefs.filters.bestOnly;
  placeFilters(); // a shorter list can lose the scrollbar
});
filterForm.addEventListener("submit", (e) => {
  e.preventDefault();
  filterSheet.dismiss();
});
document.getElementById("filter-clear").addEventListener("click", () => {
  setFilters(noFilters());
  paintFilterForm();
  filterWrap.querySelector(".sheet").focus({ preventScroll: true }); // Clear all is now disabled
});
window.addEventListener("resize", () => {
  if (filterSheet.isOpen()) placeFilters();
});

// ---------- more sheet ----------

const moreWrap = document.getElementById("more");
const moreBtn = document.querySelector(".tabs .more");
const moreSheet = createSheet({
  wrap: moreWrap,
  handle: moreWrap.querySelector(".sheet"),
  button: () => moreBtn,
  onOpen: () => {
    document.getElementById("more-sync").hidden = !state.bgg.configured || !state.bgg.username;
    paintUpdateButtons();
  },
  focus: () => moreWrap.querySelector(".sheet-row"),
});
const closeMore = () => moreSheet.close();
moreBtn.addEventListener("click", () => (moreSheet.isOpen() ? closeMore() : moreSheet.open()));
// Tapping the row for the screen you're already on doesn't fire hashchange.
moreWrap.querySelectorAll("a.sheet-row").forEach((a) => a.addEventListener("click", closeMore));
document.querySelectorAll(".update-bgg").forEach((b) =>
  b.addEventListener("click", () => {
    closeMore();
    startUpdates();
  }),
);
document.getElementById("more-copy").addEventListener("click", () => {
  closeMore();
  copyForClaude();
});
// The sync watcher follows the sync; Settings shows its progress.
document.getElementById("more-sync").addEventListener("click", async () => {
  closeMore();
  try {
    await startSync();
    if (location.hash.startsWith("#/settings")) route();
    else location.hash = "#/settings";
  } catch (err) {
    toast(err.message, 5000);
  }
});

// ---------- boot ----------

let loadedAt = 0; // when the state was last fetched; 0 = never
let booted = false; // the first fetch succeeded, so screens have real state to show
let booting = null;
let refreshing = null;
let refreshOwed = false; // a refresh was skipped for an unsent edit or a focused field

/** Fold fetched state in. Games already loaded keep their objects, so an open page stays attached, and keep unsent edits. */
function takeState(fresh) {
  fresh.games = mergeGames(state.games, fresh.games, saves.unsent);
  state = fresh;
  loadedAt = Date.now();
}

/** Fetch the state again, without repainting. */
async function reload() {
  takeState(await api.get("/api/state"));
}

const refreshAllowed = () => canRefresh({ busy: saves.busy(), focused: document.activeElement });

/**
 * Fetch the state again if it is stale (or `force`), then repaint the open screen. Skipped, and owed
 * to the next navigation or trigger, while the save queue is busy or a field has focus. It never
 * runs when the queue drains, which would rebuild the scorer between two slider drags.
 */
function refresh({ force = false } = {}) {
  if (refreshing) return refreshing;
  if (!booted || (!force && !isStale(loadedAt, Date.now()))) return Promise.resolve();
  if (!refreshAllowed()) {
    refreshOwed = true;
    return Promise.resolve();
  }
  refreshing = (async () => {
    let fresh;
    try {
      fresh = await api.get("/api/state");
    } catch {
      return; // unreachable; the next trigger tries again
    }
    // The owner may have started typing or editing while the fetch was out.
    if (!refreshAllowed()) {
      refreshOwed = true;
      return;
    }
    takeState(fresh);
    refreshOwed = false;
    if (repaintsAfterRefresh(location.hash)) repaint();
  })().finally(() => (refreshing = null));
  return refreshing;
}

/** Render the open screen again from the current state, keeping the scroll position and open sections. */
function repaint() {
  show(window.scrollY, [...view.querySelectorAll("details")].map((d) => d.open));
}

/** The app came back into view or online: load it if it never loaded, otherwise catch up. */
function resume() {
  if (!booted) return void boot();
  refresh();
  checkSync();
}

/** The first load. Until it succeeds no screen renders, and the error offers Try again. */
function boot() {
  if (booted) return Promise.resolve();
  if (booting) return booting;
  booting = (async () => {
    view.innerHTML = `<p class="empty">Loading…</p>`;
    try {
      await reload();
    } catch (e) {
      view.innerHTML = `<p class="empty">Can't reach the Tablescore server (${esc(e.message)}). Check that it's running and you're on your tailnet.</p>
        <div class="btn-row boot-retry"><button class="btn primary" id="boot-retry" type="button">Try again</button></div>`;
      view.querySelector("#boot-retry").addEventListener("click", () => boot());
      return;
    }
    booted = true;
    show(0);
    checkSync();
  })().finally(() => (booting = null));
  return booting;
}

stampEntry(null);
boot();
