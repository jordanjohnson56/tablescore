// The Games list: its filters, its sorts, and the tags that name the active filters.
// Pure module: no DOM, so the browser and tests share it.

import { finalScore } from "./rubric.js";
import { STATUSES, isHiddenType, visibleGames } from "./watchlist.js";

/** The Games list's sorts, in order. Keys are saved in prefs, so they must not change. */
export const LIST_SORTS = [
  { key: "score", label: "Score" },
  { key: "name", label: "Name" },
  { key: "plays", label: "Plays" },
  { key: "recent", label: "Recent" },
];

const SORTERS = {
  score: (final) => (a, b) => (final(b) ?? -1) - (final(a) ?? -1) || (b.bggRating ?? -1) - (a.bggRating ?? -1),
  name: () => (a, b) => a.name.localeCompare(b.name),
  plays: () => (a, b) => b.plays - a.plays,
  recent: () => (a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""),
};

// ---------- filters ----------
// Every key and option key below is saved in prefs, so they must not change.

/** Filters with one choice. The first option is always "any", which is off. `tag` names an option on its own. */
export const CHOICE_FILTERS = [
  { key: "scoring", label: "Scoring", options: [{ key: "any", label: "Any" }, { key: "scored", label: "Scored" }, { key: "todo", label: "To score" }] },
  { key: "type", label: "Type", options: [{ key: "any", label: "Any" }, { key: "base", label: "Base games" }, { key: "expansion", label: "Expansions" }] },
  {
    key: "avoidTheme", label: "Avoid theme",
    options: [{ key: "any", label: "Any" }, { key: "only", label: "Only", tag: "Avoid theme only" }, { key: "hide", label: "Hide", tag: "Avoid theme hidden" }],
  },
  {
    key: "wontScore", label: "Won't score",
    options: [{ key: "any", label: "Any" }, { key: "only", label: "Only", tag: "Won't score only" }, { key: "hide", label: "Hide", tag: "Won't score hidden" }],
  },
];

export const statusLabel = (status) => status || "Not in collection";

/** Player counts to pick from. The last one means that many or more. */
export const PLAYER_COUNTS = [1, 2, 3, 4, 5, 6, 7];
const MANY = PLAYER_COUNTS.at(-1);
export const playerCountLabel = (n) => (n === MANY ? `${n}+` : String(n));

// BGG sends 0 for a weight, average, play time or year it doesn't have.
const known = (n) => n || null;

/** From/to filters. `value` is null for a game without one; `unit` follows the number on a tag. */
export const RANGE_FILTERS = [
  { key: "score", label: "Tablescore", value: (g, settings) => finalScore(g.scores, settings) },
  { key: "bggRating", label: "BGG rating", value: (g) => g.bggRating },
  { key: "bggAvg", label: "BGG average", value: (g) => known(g.bggAvg) },
  { key: "weight", label: "Weight", value: (g) => known(g.bggWeight) },
  { key: "playTime", label: "Play time", unit: " min", value: (g) => known(g.playTime) },
  { key: "plays", label: "Plays", value: (g) => g.plays },
  { key: "year", label: "Year", value: (g) => known(g.year) },
];

/** Filters with nothing set. A new object each time, so it can be edited. */
export const noFilters = () => ({
  ...Object.fromEntries(CHOICE_FILTERS.map((f) => [f.key, "any"])),
  status: [],
  players: [],
  bestOnly: false,
  ranges: Object.fromEntries(RANGE_FILTERS.map((f) => [f.key, { from: null, to: null }])),
});

/** Filters read from prefs or the panel, with anything missing or unknown turned off. */
export function cleanFilters(raw) {
  const out = noFilters();
  if (!raw || typeof raw !== "object") return out;
  for (const { key, options } of CHOICE_FILTERS) {
    if (options.some((o) => o.key === raw[key])) out[key] = raw[key];
  }
  const picks = (all, picked) => all.filter((x) => Array.isArray(picked) && picked.includes(x));
  out.status = picks(STATUSES, raw.status);
  out.players = picks(PLAYER_COUNTS, raw.players);
  out.bestOnly = raw.bestOnly === true && out.players.length > 0;
  for (const { key } of RANGE_FILTERS) {
    for (const end of ["from", "to"]) {
      const n = raw.ranges?.[key]?.[end];
      if (Number.isFinite(n)) out.ranges[key][end] = n;
    }
  }
  return out;
}

const isRangeSet = ({ from, to }) => from != null || to != null;
const inRange = (v, { from, to }) => v != null && (from == null || v >= from) && (to == null || v <= to);

/** True when the game seats any of the picked counts and, with bestOnly, BGG voters rate that count best. */
function seatsAny(game, counts, bestOnly) {
  const min = known(game.minPlayers) ?? known(game.maxPlayers);
  if (min == null) return false;
  const max = Math.max(min, game.maxPlayers || 0);
  // BGG writes "4+" for "more than the box's 4", which is never a count the game seats.
  const best = (game.bestPlayers || "").split(",").map((s) => Number(s.trim() || NaN));
  return counts.some((n) => {
    const fits = (x) => (n === MANY ? x >= n : x === n);
    return bestOnly ? best.some((b) => fits(b) && b >= min && b <= max) : max >= n && (n === MANY || min <= n);
  });
}

const flagPasses = (choice, flag) => choice === "any" || (choice === "only") === Boolean(flag);

/** The type filter does nothing while Settings hides expansions. */
const typeChoice = (filters, settings) => (isHiddenType("Expansion", settings) ? "any" : filters.type);

/**
 * True when a game passes every filter that is set. Within Status or Players any
 * one pick is enough. A game with no value for a set filter doesn't pass it.
 */
export function matchesFilters(game, filters, settings) {
  const scored = finalScore(game.scores, settings) != null;
  // Nothing to score until the game has been played at least once, and never if marked Won't score.
  if (filters.scoring === "scored" && !scored) return false;
  if (filters.scoring === "todo" && (scored || !(game.plays > 0) || game.wontScore)) return false;
  const type = typeChoice(filters, settings);
  if (type !== "any" && (type === "expansion") !== (game.type === "Expansion")) return false;
  if (!flagPasses(filters.avoidTheme, game.avoidTheme) || !flagPasses(filters.wontScore, game.wontScore)) return false;
  if (filters.status.length && !filters.status.includes(game.status || "")) return false;
  if (filters.players.length && !seatsAny(game, filters.players, filters.bestOnly)) return false;
  return RANGE_FILTERS.every(({ key, value }) => !isRangeSet(filters.ranges[key]) || inRange(value(game, settings), filters.ranges[key]));
}

const orList = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} or ${xs.at(-1)}`);

function rangeLabel({ from, to }, unit = "") {
  if (from === to) return `${from}${unit}`;
  if (to == null) return `from ${from}${unit}`;
  if (from == null) return `up to ${to}${unit}`;
  return `${from}–${to}${unit}`;
}

/** The filters that are set, one { key, label } per field, in panel order. clearFilter takes the key. */
export function activeFilters(filters, settings) {
  const tags = [];
  const choice = (key, value) => {
    const o = CHOICE_FILTERS.find((f) => f.key === key).options.find((x) => x.key === value);
    if (value !== "any") tags.push({ key, label: o.tag || o.label });
  };
  choice("scoring", filters.scoring);
  if (filters.status.length) tags.push({ key: "status", label: orList(filters.status.map(statusLabel)) });
  if (filters.players.length) {
    const counts = orList(filters.players.map(playerCountLabel));
    const one = filters.players.length === 1 && filters.players[0] === 1;
    tags.push({ key: "players", label: filters.bestOnly ? `Best at ${counts}` : `${counts} ${one ? "player" : "players"}` });
  }
  for (const { key, label, unit } of RANGE_FILTERS) {
    if (isRangeSet(filters.ranges[key])) tags.push({ key, label: `${label} ${rangeLabel(filters.ranges[key], unit)}` });
  }
  choice("type", typeChoice(filters, settings));
  choice("avoidTheme", filters.avoidTheme);
  choice("wontScore", filters.wontScore);
  return tags;
}

/** The filters with one field turned off. Returns a new object. */
export function clearFilter(filters, key) {
  const off = noFilters();
  if (key in off.ranges) return { ...filters, ranges: { ...filters.ranges, [key]: off.ranges[key] } };
  return { ...filters, [key]: off[key], ...(key === "players" ? { bestOnly: false } : {}) };
}

/**
 * The Games list: the games the main list shows, narrowed by the filters and a
 * case-insensitive name search, then sorted. An unknown sort falls back to
 * Score. Returns a new array.
 */
export function listGames(games, settings, { filters = noFilters(), sort = "score", q = "" } = {}) {
  const needle = (q || "").trim().toLowerCase();
  const final = (g) => finalScore(g.scores, settings);
  return visibleGames(games, settings)
    .filter((g) => matchesFilters(g, filters, settings) && (!needle || g.name.toLowerCase().includes(needle)))
    .sort((SORTERS[sort] || SORTERS.score)(final));
}
