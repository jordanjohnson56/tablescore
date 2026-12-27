import { test } from "node:test";
import assert from "node:assert/strict";
import { CRITERIA, DEFAULT_SETTINGS } from "../public/js/rubric.js";
import { LIST_SORTS, activeFilters, cleanFilters, clearFilter, listGames, matchesFilters, noFilters } from "../public/js/list.js";

const base = { type: "Base", scores: {}, plays: 0, status: "", avoidTheme: false, wontScore: false, bggRating: null };
const game = (name, extra = {}) => ({ ...base, name, ...extra });
const vec = (xs) => Object.fromEntries(CRITERIA.map((c, i) => [c.key, xs[i]]));
const S91 = vec([9, 4, 9, 10, 9, 9, 8]); // 9.1
const S76 = vec([7, 8, 7, 4, 7, 10, 6]); // 7.6
const PARTIAL = { desire: 8, table: 7 };

const LIST = [
  game("Brass", { id: 1, scores: S91, bggRating: 9.1, plays: 12, status: "Owned", minPlayers: 2, maxPlayers: 4, bestPlayers: "3,4", bggWeight: 3.87, bggAvg: 8.57, playTime: 120, year: 2018 }),
  game("Pax Pamir", { id: 2, scores: S76, bggRating: 7, plays: 2, status: "Owned", avoidTheme: true, minPlayers: 1, maxPlayers: 5, bestPlayers: "4", bggWeight: 3, year: 2019 }),
  game("Ark Nova", { id: 3, bggRating: 8.2, plays: 3, status: "Wishlist", minPlayers: 1, maxPlayers: 4, bestPlayers: "2", bggWeight: 2 }),
  game("Azul", { id: 4, scores: PARTIAL, plays: 1, status: "Want" }),
  game("Cascadia", { id: 5, plays: 0, status: "Want to play", bggWeight: 0, playTime: 0, year: 0, bggAvg: 0 }),
  game("Dune", { id: 6, plays: 4, status: "Preordered", wontScore: true, minPlayers: 2, maxPlayers: 8, bestPlayers: "6,8" }),
  game("Root", { id: 7, scores: S91, plays: 5 }),
  game("Bookwyrm", { id: 8, watchStage: "reviews", plays: 1, status: "Wishlist" }),
  game("Iron Clays", { id: 9, type: "Expansion", plays: 2, avoidTheme: true }),
];
const ALL = ["Ark Nova", "Azul", "Brass", "Cascadia", "Dune", "Iron Clays", "Pax Pamir", "Root"];
const NO_EXP = { ...DEFAULT_SETTINGS, hideExpansions: true };
/** Names the list shows, by name, with these filters set. */
const names = (raw, settings = DEFAULT_SETTINGS, extra = {}) =>
  listGames(LIST, settings, { filters: cleanFilters(raw), sort: "name", ...extra }).map((g) => g.name);
const range = (key, from = null, to = null) => ({ ranges: { [key]: { from, to } } });

test("with no filters the list shows every game the main list shows", () => {
  assert.deepEqual(names({}), ALL);
  assert.equal(listGames(LIST, DEFAULT_SETTINGS).length, ALL.length);
});

test("To score keeps unscored and partly scored games with plays, and drops unplayed, Won't score and scored games", () => {
  assert.deepEqual(names({ scoring: "todo" }), ["Ark Nova", "Azul", "Iron Clays"]);
  assert.deepEqual(names({ scoring: "scored" }), ["Brass", "Pax Pamir", "Root"]);
});

test("Status keeps any of the picked ones, including Not in collection", () => {
  assert.deepEqual(names({ status: ["Owned"] }), ["Brass", "Pax Pamir"]);
  assert.deepEqual(names({ status: ["Owned", "Want"] }), ["Azul", "Brass", "Pax Pamir"]);
  assert.deepEqual(names({ status: [""] }), ["Iron Clays", "Root"]);
});

test("Avoid theme and Won't score can each be the only games or be hidden", () => {
  assert.deepEqual(names({ avoidTheme: "only" }), ["Iron Clays", "Pax Pamir"]);
  assert.deepEqual(names({ avoidTheme: "hide" }), ["Ark Nova", "Azul", "Brass", "Cascadia", "Dune", "Root"]);
  assert.deepEqual(names({ wontScore: "only" }), ["Dune"]);
  assert.ok(!names({ wontScore: "hide" }).includes("Dune"));
});

test("Type picks base games or expansions, and is ignored while Settings hides expansions", () => {
  assert.deepEqual(names({ type: "expansion" }), ["Iron Clays"]);
  assert.ok(!names({ type: "base" }).includes("Iron Clays"));
  assert.deepEqual(names({ type: "expansion" }, NO_EXP), ALL.filter((n) => n !== "Iron Clays"));
  assert.deepEqual(activeFilters(cleanFilters({ type: "expansion" }), NO_EXP), []);
});

test("Players keeps games that seat any picked count; 7+ is seven or more", () => {
  assert.deepEqual(names({ players: [1] }), ["Ark Nova", "Pax Pamir"]);
  assert.deepEqual(names({ players: [5] }), ["Dune", "Pax Pamir"]);
  assert.deepEqual(names({ players: [1, 7] }), ["Ark Nova", "Dune", "Pax Pamir"]);
  assert.deepEqual(names({ players: [7] }), ["Dune"]);
});

test("Only where it's best keeps games voted best at a picked count", () => {
  assert.deepEqual(names({ players: [4], bestOnly: true }), ["Brass", "Pax Pamir"]);
  assert.deepEqual(names({ players: [2, 3], bestOnly: true }), ["Ark Nova", "Brass"]);
  assert.deepEqual(names({ players: [7], bestOnly: true }), ["Dune"]);
  assert.deepEqual(names({ players: [5], bestOnly: true }), []);
  assert.deepEqual(names({ bestOnly: true }), ALL, "needs a count");
});

test("a best count of 4+ means more than the box seats, so it matches no count", () => {
  const g = game("Four", { minPlayers: 2, maxPlayers: 4, bestPlayers: "4+" });
  for (const n of [4, 5, 7]) assert.equal(matchesFilters(g, cleanFilters({ players: [n], bestOnly: true }), DEFAULT_SETTINGS), false, n);
});

test("a range includes both ends, and either end can be left out", () => {
  assert.deepEqual(names(range("weight", 2, 3)), ["Ark Nova", "Pax Pamir"]);
  assert.deepEqual(names(range("weight", 3)), ["Brass", "Pax Pamir"]);
  assert.deepEqual(names(range("score", 7.6, 7.6)), ["Pax Pamir"]);
  assert.deepEqual(names(range("bggRating", null, 8.2)), ["Ark Nova", "Pax Pamir"]);
  assert.deepEqual(names(range("bggAvg", 8)), ["Brass"]);
  assert.deepEqual(names(range("year", 2019)), ["Pax Pamir"]);
  assert.deepEqual(names(range("plays", null, 0)), ["Cascadia"], "0 is a real number of plays");
});

test("a game with no value, or BGG's 0 for unknown, is left out only while that field is filtered", () => {
  for (const key of ["weight", "playTime", "year", "bggAvg"]) assert.ok(!names(range(key, null, 9999)).includes("Cascadia"), key);
  assert.ok(!names({ players: [1, 2, 3, 4, 5, 6, 7] }).includes("Root"));
  assert.ok(names(range("plays", 0)).includes("Root"));
});

test("a game must pass every filter that is set, and the search", () => {
  const both = { status: ["Owned"], ...range("weight", null, 3) };
  assert.deepEqual(names(both), ["Pax Pamir"]);
  assert.deepEqual(names({ status: ["Owned"] }, DEFAULT_SETTINGS, { q: "  BRASS " }), ["Brass"]);
  assert.deepEqual(names(both, DEFAULT_SETTINGS, { q: "brass" }), []);
});

test("filters never bring back a game the main list hides", () => {
  assert.deepEqual(names({ status: ["Wishlist"] }), ["Ark Nova"]);
  assert.deepEqual(names({ status: ["Wishlist"] }, { ...DEFAULT_SETTINGS, includeWatching: true }), ["Ark Nova", "Bookwyrm"]);
  assert.deepEqual(names({ avoidTheme: "only" }, NO_EXP), ["Pax Pamir"]);
});

test("cleaning saved filters turns off whatever is missing or unknown", () => {
  for (const raw of [undefined, null, "owned", 3, [], {}]) assert.deepEqual(cleanFilters(raw), noFilters());
  const junk = { scoring: "nope", status: ["Owned", "Lost"], players: ["2", 2, 12], bestOnly: "yes", ranges: { weight: { from: "2", to: 3 }, nope: { from: 1 } } };
  assert.deepEqual(cleanFilters(junk), { ...noFilters(), status: ["Owned"], players: [2], ranges: { ...noFilters().ranges, weight: { from: null, to: 3 } } });
  const good = cleanFilters({ scoring: "scored", players: [2], bestOnly: true, ...range("year", 2000, 2020) });
  assert.deepEqual(cleanFilters(JSON.parse(JSON.stringify(good))), good);
});

test("each active filter gets one tag that names it", () => {
  const labels = (raw) => activeFilters(cleanFilters(raw), DEFAULT_SETTINGS).map((t) => t.label);
  assert.deepEqual(labels({}), []);
  assert.deepEqual(labels({ scoring: "todo", status: ["Owned", ""], type: "base", avoidTheme: "hide", wontScore: "only" }), [
    "To score", "Owned or Not in collection", "Base games", "Avoid theme hidden", "Won't score only",
  ]);
  assert.deepEqual(labels({ players: [2, 4, 7] }), ["2, 4 or 7+ players"]);
  assert.deepEqual(labels({ players: [1] }), ["1 player"]);
  assert.deepEqual(labels({ players: [4], bestOnly: true }), ["Best at 4"]);
  assert.deepEqual(labels(range("weight", 2, 3)), ["Weight 2–3"]);
  assert.deepEqual(labels(range("playTime", null, 60)), ["Play time up to 60 min"]);
  assert.deepEqual(labels(range("year", 2015)), ["Year from 2015"]);
  assert.deepEqual(labels(range("plays", 0, 0)), ["Plays 0"]);
});

test("clearing every tag one by one leaves no filters, and never edits the original", () => {
  const all = cleanFilters({ scoring: "scored", status: ["Owned"], players: [2], bestOnly: true, type: "base", avoidTheme: "hide", wontScore: "hide", ...range("score", 7) });
  const before = structuredClone(all);
  const tags = activeFilters(all, DEFAULT_SETTINGS);
  assert.equal(tags.length, 7);
  assert.deepEqual(tags.reduce((f, t) => clearFilter(f, t.key), all), noFilters());
  assert.deepEqual(all, before);
});

test("the sorts keep their keys, labels and order", () => {
  assert.deepEqual(LIST_SORTS.map((s) => [s.key, s.label]), [["score", "Score"], ["name", "Name"], ["plays", "Plays"], ["recent", "Recent"]]);
});

test("the Score sort puts Tablescore first, then unscored games by BGG rating, then games with neither", () => {
  const games = [
    game("Neither", { id: 1 }),
    game("Rated 6", { id: 2, bggRating: 6 }),
    game("Scored 7.6", { id: 3, scores: S76 }),
    game("Rated 8", { id: 4, bggRating: 8 }),
    game("Scored 9.1", { id: 5, scores: S91, bggRating: 5 }),
  ];
  const names = (sort) => listGames(games, DEFAULT_SETTINGS, { sort }).map((g) => g.name);
  assert.deepEqual(names("score"), ["Scored 9.1", "Scored 7.6", "Rated 8", "Rated 6", "Neither"]);
  assert.deepEqual(names("nonsense"), names("score"));
});

test("a watched game with only a Predicted score sorts as unscored, not by its prediction", () => {
  const games = [
    game("Predicted", { id: 1, watchStage: "reviews", predictedScore: 9.9 }),
    game("Scored", { id: 2, scores: S76 }),
    game("Rated", { id: 3, bggRating: 7 }),
  ];
  const settings = { ...DEFAULT_SETTINGS, includeWatching: true };
  assert.deepEqual(listGames(games, settings, { sort: "score" }).map((g) => g.name), ["Scored", "Rated", "Predicted"]);
});

test("the Name, Plays and Recent sorts each order the list", () => {
  const games = [
    game("Cascadia", { id: 1, plays: 3, updatedAt: "2026-01-02T00:00:00Z" }),
    game("Azul", { id: 2, plays: 9 }),
    game("Brass", { id: 3, plays: 1, updatedAt: "2026-03-01T00:00:00Z" }),
  ];
  const names = (sort) => listGames(games, DEFAULT_SETTINGS, { sort }).map((g) => g.name);
  assert.deepEqual(names("name"), ["Azul", "Brass", "Cascadia"]);
  assert.deepEqual(names("plays"), ["Azul", "Cascadia", "Brass"]);
  assert.deepEqual(names("recent"), ["Brass", "Cascadia", "Azul"]);
});

test("listGames returns a new array and leaves the input order alone", () => {
  const games = [game("Brass", { id: 1 }), game("Azul", { id: 2 })];
  const out = listGames(games, DEFAULT_SETTINGS, { sort: "name" });
  assert.notEqual(out, games);
  assert.deepEqual(out.map((g) => g.name), ["Azul", "Brass"]);
  assert.deepEqual(games.map((g) => g.name), ["Brass", "Azul"]);
});
