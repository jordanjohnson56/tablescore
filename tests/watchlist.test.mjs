import { test } from "node:test";
import assert from "node:assert/strict";
import { CRITERIA, DEFAULT_SETTINGS } from "../public/js/rubric.js";
import {
  bggDrift, bggUpdates, bggUrl, bgoSearchUrl, claudeExport, monthLabel, predictionToUse, rankings, rowNumber, sortWatchlist, summaryStats, targetCurrency, visibleGames, watchHints,
} from "../public/js/watchlist.js";

const base = { type: "Base", scores: {}, plays: 0, status: "", avoidTheme: false, bggRating: null };
const game = (name, extra = {}) => ({ ...base, name, ...extra });
const vec = (xs) => Object.fromEntries(CRITERIA.map((c, i) => [c.key, xs[i]]));

test("the main list shows expansions unless hideExpansions is on", () => {
  const games = [game("Brass"), game("Brass: Expansion", { type: "Expansion" })];
  const names = (settings) => visibleGames(games, settings).map((g) => g.name);
  assert.deepEqual(names(DEFAULT_SETTINGS), ["Brass", "Brass: Expansion"]);
  assert.deepEqual(names({ ...DEFAULT_SETTINGS, hideExpansions: true }), ["Brass"]);
});

test("the main list leaves out watched games", () => {
  const games = [game("Brass"), game("Bookwyrm", { watchStage: "campaign" }), game("Passed", { watchStage: "pass" })];
  assert.deepEqual(visibleGames(games, DEFAULT_SETTINGS).map((g) => g.name), ["Brass"]);
});

test("the main list shows watched games when includeWatching is on", () => {
  const games = [game("Brass"), game("Bookwyrm", { watchStage: "campaign" }), game("Watched exp", { type: "Expansion", watchStage: "awaiting" })];
  const names = (settings) => visibleGames(games, settings).map((g) => g.name);
  assert.deepEqual(names({ ...DEFAULT_SETTINGS, includeWatching: true }), ["Brass", "Bookwyrm", "Watched exp"]);
  assert.deepEqual(names({ ...DEFAULT_SETTINGS, includeWatching: true, hideExpansions: true }), ["Brass", "Bookwyrm"]);
});

test("Claude export leaves out watched games", () => {
  const watched = game("Excursions", { watchStage: "reviews", scores: vec([9, 9, 9, 9, 9, 9, 9]), bggRating: 8 });
  assert.deepEqual(claudeExport([...COLLECTION, watched], DEFAULT_SETTINGS), claudeExport(COLLECTION, DEFAULT_SETTINGS));
});

// A small collection covering each kind of export line. Scores come from the
// rubric tests' spreadsheet cases (9.1, 7.6 and 6.1).
const COLLECTION = [
  game("Pax Pamir", { scores: vec([7, 8, 7, 4, 7, 10, 6]), plays: 2, status: "Owned", avoidTheme: true }),
  game("Brass: Birmingham", { scores: vec([9, 4, 9, 10, 9, 9, 8]), plays: 12, status: "Owned" }),
  game("Ark Nova", { bggRating: 7.5, status: "Wishlist" }),
  game("Azul", { bggRating: 8 }),
  game("Unrated", {}),
  game("Brass: Iron Clays", { type: "Expansion", scores: vec([5, 5, 7, 6, 8, 7, 7]), plays: 1 }),
];
const HEADER = [
  "My board game ratings from my Tablescore rubric (weights: Desire to Play 40, Table Appeal 15, Decision Depth & Tension 10, Interaction Quality 10, Replayability & Strategic Variety 10, Art & Production 10, Theme & Narrative 5; stretch 1.25).",
  "Scored games (final score | criteria in that order | plays | status | avoid-theme):",
];

test("Claude export lists scored games by score, then unscored games by BGG rating", () => {
  const out = claudeExport(COLLECTION, DEFAULT_SETTINGS);
  assert.equal(out.text, [
    ...HEADER,
    "- Brass: Birmingham: 9.1 | 9/4/9/10/9/9/8 | 12 plays | Owned",
    "- Pax Pamir: 7.6 | 7/8/7/4/7/10/6 | 2 plays | Owned | AVOID THEME",
    "- Brass: Iron Clays: 6.1 | 5/5/7/6/8/7/7 | 1 plays | -",
    "",
    "Not yet rescored (old BGG rating):",
    "- Azul: 8.0",
    "- Ark Nova: 7.5 (Wishlist)",
  ].join("\n"));
  assert.equal(out.scored, 3);
  assert.equal(out.rest, 2);
});

test("Claude export leaves hidden expansions out", () => {
  const out = claudeExport(COLLECTION, { ...DEFAULT_SETTINGS, hideExpansions: true });
  assert.equal(out.text, [
    ...HEADER,
    "- Brass: Birmingham: 9.1 | 9/4/9/10/9/9/8 | 12 plays | Owned",
    "- Pax Pamir: 7.6 | 7/8/7/4/7/10/6 | 2 plays | Owned | AVOID THEME",
    "",
    "Not yet rescored (old BGG rating):",
    "- Azul: 8.0",
    "- Ark Nova: 7.5 (Wishlist)",
  ].join("\n"));
  assert.equal(out.scored, 2);
});

test("Claude export has no unscored section when no unscored game has a BGG rating", () => {
  const out = claudeExport([COLLECTION[1], COLLECTION[4]], DEFAULT_SETTINGS);
  assert.equal(out.text, [...HEADER, "- Brass: Birmingham: 9.1 | 9/4/9/10/9/9/8 | 12 plays | Owned"].join("\n"));
  assert.equal(out.rest, 0);
});

// ---------- Watchlist order ----------

const watched = (name, watchStage, deliveryEst = null) => game(name, { watchStage, deliveryEst });
const order = (games) => sortWatchlist(games).map((g) => g.name);

test("the Watchlist lists watched games by stage, with Decided stages after the active ones", () => {
  const games = [
    watched("Passed", "pass"),
    watched("Reviewed", "reviews"),
    watched("Bought", "buy"),
    game("Brass"),
    watched("Delivered", "delivered"),
    watched("Live", "campaign"),
    watched("Shipping", "awaiting"),
  ];
  assert.deepEqual(order(games), ["Live", "Shipping", "Delivered", "Reviewed", "Bought", "Passed"]);
});

test("within a stage, the Watchlist goes by estimated delivery month, games without one last, then by name", () => {
  const games = [
    watched("Zebra", "awaiting"),
    watched("Later", "awaiting", "2028-01"),
    watched("Apple", "awaiting"),
    watched("Bravo", "awaiting", "2027-10"),
    watched("Alpha", "awaiting", "2027-10"),
    watched("Soon", "awaiting", "2027-03"),
    watched("Live", "campaign"),
  ];
  assert.deepEqual(order(games), ["Live", "Soon", "Alpha", "Bravo", "Later", "Apple", "Zebra"]);
});

// ---------- Watchlist hints ----------

const kinds = (g, today) => watchHints(g, today).map((h) => h.kind);
const FULL = vec([9, 9, 9, 9, 9, 9, 9]);

test("the campaign ended hint shows only for a Campaign live game whose end date has passed", () => {
  const today = "2026-10-21";
  const hint = (watchStage, campaignEnd) => kinds(game("Kings Gambit", { watchStage, campaignEnd }), today);
  assert.deepEqual(hint("campaign", "2026-10-20"), ["campaignEnded"]);
  assert.deepEqual(hint("campaign", "2026-10-21"), [], "the campaign is still live on its end date");
  assert.deepEqual(hint("campaign", "2026-10-30"), []);
  assert.deepEqual(hint("campaign", null), []);
  assert.deepEqual(hint("awaiting", "2026-10-20"), []);
  assert.deepEqual(hint("pass", "2026-10-20"), []);
  assert.deepEqual(hint(null, "2026-10-20"), []);
  assert.deepEqual(watchHints(game("Kings Gambit", { watchStage: "campaign", campaignEnd: "2026-10-20" }), today), [
    { kind: "campaignEnded", text: "Campaign ended 2026-10-20.", button: "Move to Awaiting delivery?" },
  ]);
});

test("the delivery passed hint shows at Awaiting delivery once the estimated month is over", () => {
  const today = "2026-10-21";
  const hint = (watchStage, deliveryEst) => kinds(game("Bookwyrm", { watchStage, deliveryEst }), today);
  assert.deepEqual(hint("awaiting", "2026-09"), ["deliveryPassed"]);
  assert.deepEqual(hint("awaiting", "2026-10"), [], "a game due this month is not late yet");
  assert.deepEqual(hint("awaiting", "2026-11"), []);
  assert.deepEqual(hint("awaiting", null), []);
  for (const stage of ["campaign", "delivered", "reviews", "buy"]) assert.ok(!hint(stage, "2026-09").includes("deliveryPassed"), stage);
  assert.deepEqual(watchHints(game("Bookwyrm", { watchStage: "awaiting", deliveryEst: "2026-09" }), today), [
    { kind: "deliveryPassed", text: "Estimated delivery Sep 2026 has passed.", button: "Move to Delivered?" },
  ]);
});

test("the delivery passed hint crosses the year boundary on the first of the month", () => {
  const g = game("Bookwyrm", { watchStage: "awaiting", deliveryEst: "2026-12" });
  assert.deepEqual(kinds(g, "2026-12-31"), []);
  assert.deepEqual(kinds(g, "2027-01-01"), ["deliveryPassed"]);
});

test("an owned or played watched game offers to stop watching, and to score it when there is something to score", () => {
  const today = "2026-10-21";
  const hint = (extra) => watchHints(game("Excursions", { watchStage: "reviews", ...extra }), today);
  assert.deepEqual(hint({ status: "Owned" }), [
    { kind: "owned", text: "You own it now.", button: "Stop watching", score: false },
  ]);
  assert.deepEqual(hint({ plays: 2 }), [
    { kind: "owned", text: "You've logged 2 plays.", button: "Stop watching and score it", score: true },
  ]);
  assert.equal(hint({ plays: 1 })[0].text, "You've logged 1 play.");
  assert.deepEqual(hint({ status: "Owned", plays: 2 })[0].text, "You own it and have logged 2 plays.");
  assert.equal(hint({ plays: 2, scores: FULL })[0].button, "Stop watching");
  assert.equal(hint({ plays: 2, wontScore: true })[0].button, "Stop watching");
  assert.equal(hint({ plays: 2, scores: vec([9, 9, 9, null, null, null, null]) })[0].button, "Stop watching and score it");
});

test("the owned hint shows at every watch stage and is then the only hint", () => {
  const today = "2026-10-21";
  for (const watchStage of ["campaign", "awaiting", "delivered", "reviews", "buy", "pass"]) {
    assert.deepEqual(kinds(game("Excursions", { watchStage, status: "Owned" }), today), ["owned"], watchStage);
  }
  assert.deepEqual(kinds(game("Late", { watchStage: "campaign", campaignEnd: "2026-10-01", status: "Owned" }), today), ["owned"]);
  assert.deepEqual(kinds(game("Late", { watchStage: "awaiting", deliveryEst: "2026-01", plays: 1 }), today), ["owned"]);
});

test("a status other than Owned with no plays is not owning it", () => {
  for (const status of ["Wishlist", "Preordered", "Prev. owned", "Want to play", ""]) {
    assert.deepEqual(kinds(game("Bookwyrm", { watchStage: "buy", status }), "2026-10-21"), [], status);
  }
});

test("a Reviews out game without a full score offers a new prediction", () => {
  const today = "2026-10-21";
  const hint = (extra) => watchHints(game("Excursions", { watchStage: "reviews", predictedScore: null, ...extra }), today);
  assert.deepEqual(hint({ predictedScore: 7.2 }), [
    { kind: "repredict", text: "Reviews are out. Predicted 7.2 may predate them.", button: "Predict again" },
  ]);
  assert.deepEqual(hint({}), [
    { kind: "repredict", text: "Reviews are out. No Predicted score yet.", button: "Predict my score" },
  ]);
  assert.deepEqual(hint({ predictedScore: 7, scores: FULL }), []);
  for (const watchStage of ["delivered", "buy"]) assert.deepEqual(kinds(game("Excursions", { watchStage, predictedScore: 7 }), today), [], watchStage);
});

test("a game that isn't Watching gets no hints, even when owned and played", () => {
  assert.deepEqual(watchHints(game("Brass", { watchStage: null, status: "Owned", plays: 4 }), "2026-10-21"), []);
  assert.deepEqual(watchHints(game("Brass", { status: "Owned", plays: 4 }), "2026-10-21"), []);
});

test("watchHints leaves the game alone", () => {
  const g = game("Excursions", { watchStage: "reviews", predictedScore: 7.2, status: "Owned", plays: 2, scores: vec([9, 9, 9, null, null, null, null]) });
  const before = structuredClone(g);
  watchHints(g, "2026-10-21");
  assert.deepEqual(g, before);
});

// ---------- "Use it as the Predicted score" ----------

test("a finished prediction for a watched game is offered as its Predicted score when it differs", () => {
  const done = (final) => ({ status: "done", final });
  const watched = (predictedScore) => game("Excursions", { watchStage: "reviews", predictedScore });
  assert.equal(predictionToUse(watched(7.2), done(7.9)), 7.9);
  assert.equal(predictionToUse(watched(null), done(7.9)), 7.9);
  assert.equal(predictionToUse(watched(7.9), done(7.9)), null, "already the Predicted score");
  assert.equal(predictionToUse(watched(7.2), done(7.94)), 7.9, "rounded to one decimal, as the server stores it");
  assert.equal(predictionToUse(watched(7.9), done(7.94)), null);
  assert.equal(predictionToUse(watched(7.2), { status: "running", final: null }), null);
  assert.equal(predictionToUse(watched(7.2), { status: "error", final: null }), null);
  assert.equal(predictionToUse(watched(7.2), done(null)), null);
  assert.equal(predictionToUse(watched(7.2), undefined), null);
  assert.equal(predictionToUse(game("Brass", { predictedScore: null }), done(7.9)), null, "not Watching");
});

test("a target price with no currency is in USD", () => {
  assert.equal(targetCurrency(game("Bookwyrm", { targetPrice: 45, targetCurrency: null })), "USD");
  assert.equal(targetCurrency(game("Bookwyrm", { targetPrice: 45 })), "USD");
  assert.equal(targetCurrency(game("Bookwyrm", { targetPrice: 45, targetCurrency: "EUR" })), "EUR");
});

test("estimated delivery reads as a short month and year", () => {
  assert.equal(monthLabel("2027-10"), "Oct 2027");
  assert.equal(monthLabel("2028-01"), "Jan 2028");
  assert.equal(monthLabel(null), "");
});

test("Claude export lists watched games in a separate predicted section when includeWatching is on, with any real score labelled beside the prediction", () => {
  const watched = [
    game("Excursions", { watchStage: "reviews", predictedScore: 7.9, scores: vec([9, 9, 9, 9, 9, 9, 9]), bggRating: 8 }),
    game("Bookwyrm", { watchStage: "campaign", predictedScore: 7.3 }),
    game("No guess yet", { watchStage: "awaiting" }),
  ];
  const out = claudeExport([...COLLECTION, ...watched], { ...DEFAULT_SETTINGS, includeWatching: true });
  assert.equal(out.text, [
    ...HEADER,
    "- Brass: Birmingham: 9.1 | 9/4/9/10/9/9/8 | 12 plays | Owned",
    "- Pax Pamir: 7.6 | 7/8/7/4/7/10/6 | 2 plays | Owned | AVOID THEME",
    "- Brass: Iron Clays: 6.1 | 5/5/7/6/8/7/7 | 1 plays | -",
    "",
    "Not yet rescored (old BGG rating):",
    "- Azul: 8.0",
    "- Ark Nova: 7.5 (Wishlist)",
    "",
    "Watching (predicted): crowdfunded games I haven't played; scores are my predictions from reviews, not real scores (predicted score | watch stage):",
    "- Excursions: 7.9 predicted (scored 10.0) | Reviews out",
    "- Bookwyrm: 7.3 predicted | Campaign live",
    "- No guess yet: — predicted | Awaiting delivery",
  ].join("\n"));
  assert.equal(out.scored, 3);
  assert.equal(out.rest, 2);
  assert.equal(out.watching, 3);
});

test("Claude export has no predicted section when includeWatching is on but nothing is watched", () => {
  const on = claudeExport(COLLECTION, { ...DEFAULT_SETTINGS, includeWatching: true });
  assert.equal(on.text, claudeExport(COLLECTION, DEFAULT_SETTINGS).text);
  assert.equal(on.watching, 0);
});

test("Summary statistics never use predicted scores", () => {
  const watched = [game("Excursions", { watchStage: "reviews", predictedScore: 10 }), game("Bookwyrm", { watchStage: "campaign", predictedScore: 2 })];
  for (const includeWatching of [false, true]) {
    const s = summaryStats([...COLLECTION, ...watched], { ...DEFAULT_SETTINGS, includeWatching });
    assert.deepEqual(s.scored.map((g) => g.name), ["Pax Pamir", "Brass: Birmingham", "Brass: Iron Clays"]);
    assert.equal(s.new.n, 3);
    assert.equal(s.new.mean.toFixed(2), "7.60");
    assert.deepEqual(s.new.histogram[0], [10, 0]); // the predicted 10 never lands in the histogram
    assert.equal(s.games.length, includeWatching ? 8 : 6);
  }
});

test("rankings place scored games by Tablescore, with ties sharing a place", () => {
  const games = [
    game("Brass", { id: 1, scores: vec([10, 10, 10, 10, 10, 10, 10]) }),
    game("Avalon", { id: 2, scores: vec([10, 10, 10, 10, 10, 10, 10]) }),
    game("Root", { id: 3, scores: vec([9, 4, 9, 10, 9, 9, 8]) }),
    game("Unscored", { id: 4 }),
  ];
  const r = rankings(games, DEFAULT_SETTINGS);
  assert.equal(r.total, 3);
  assert.deepEqual(r.get(1), { place: 1, tied: true });
  assert.deepEqual(r.get(2), { place: 1, tied: true });
  assert.deepEqual(r.get(3), { place: 3, tied: false });
  assert.equal(r.get(4), null);
});

test("rankings leave out expansions and games the main list hides", () => {
  const scores = vec([9, 4, 9, 10, 9, 9, 8]);
  const games = [
    game("Dune", { id: 1, scores: vec([10, 10, 10, 10, 10, 10, 10]) }),
    game("Dune: Rise of Ix", { id: 2, type: "Expansion", scores }),
    game("Watched", { id: 3, watchStage: "reviews", scores }),
    game("Root", { id: 4, scores }),
  ];
  const r = rankings(games, DEFAULT_SETTINGS);
  assert.equal(r.total, 2);
  assert.equal(r.get(2), null);
  assert.equal(r.get(3), null);
  assert.deepEqual(r.get(4), { place: 2, tied: false });
});

test("outside links point at the BGG page and a Board Game Oracle search", () => {
  assert.equal(bggUrl(224517), "https://boardgamegeek.com/boardgame/224517");
  assert.equal(
    bgoSearchUrl("Brass: Birmingham & Co"),
    "https://www.boardgameoracle.com/boardgame/search?q=Brass%3A%20Birmingham%20%26%20Co",
  );
});

// ---------- BGG drift, the Update BGG flow, row number ----------

const S91 = vec([9, 4, 9, 10, 9, 9, 8]); // 9.1
const S76 = vec([7, 8, 7, 4, 7, 10, 6]); // 7.6
const S99 = vec([9, 9, 9, 9, 9, 9, 9]); // 10.0 at the default stretch
const PARTIAL = { desire: 8, table: 7 };

test("a scored game with a BGG ID and no BGG rating needs its Tablescore typed into BGG", () => {
  assert.equal(bggDrift(game("Brass", { bggId: 1, scores: S91 }), DEFAULT_SETTINGS), 9.1);
});

test("there is no BGG drift when the BGG rating matches or is within 0.05", () => {
  const drift = (bggRating) => bggDrift(game("Brass", { bggId: 1, scores: S91, bggRating }), DEFAULT_SETTINGS);
  assert.equal(drift(9.1), null);
  assert.equal(drift(9.14), null);
  assert.equal(drift(9.0), 9.1);
  assert.equal(drift(9.2), 9.1);
});

test("there is no BGG drift without a BGG ID or without a full score", () => {
  assert.equal(bggDrift(game("No ID", { scores: S91 }), DEFAULT_SETTINGS), null);
  assert.equal(bggDrift(game("Unscored", { bggId: 1, bggRating: 7 }), DEFAULT_SETTINGS), null);
  assert.equal(bggDrift(game("Partial", { bggId: 1, scores: PARTIAL, bggRating: 7 }), DEFAULT_SETTINGS), null);
});

test("BGG drift follows the settings passed in", () => {
  const g = game("Nines", { bggId: 1, scores: S99, bggRating: 10 });
  assert.equal(bggDrift(g, DEFAULT_SETTINGS), null);
  assert.equal(bggDrift(g, { ...DEFAULT_SETTINGS, stretch: 1 }), 9);
});

test("the Update BGG flow goes by Tablescore then name, and leaves out matching and hidden games", () => {
  const games = [
    game("Low", { id: 1, bggId: 1, scores: S76 }),
    game("Up to date", { id: 2, bggId: 2, scores: S91, bggRating: 9.1 }),
    game("High B", { id: 3, bggId: 3, scores: S91, bggRating: 5 }),
    game("High A", { id: 4, bggId: 4, scores: S91 }),
    game("Unscored", { id: 5, bggId: 5, bggRating: 7 }),
    game("Expansion", { id: 6, bggId: 6, scores: S99, type: "Expansion" }),
    game("Watched", { id: 7, bggId: 7, scores: S99, watchStage: "reviews" }),
  ];
  const names = (settings) => bggUpdates(games, settings).map((g) => g.name);
  assert.deepEqual(names({ ...DEFAULT_SETTINGS, hideExpansions: true }), ["High A", "High B", "Low"]);
  assert.deepEqual(names({ ...DEFAULT_SETTINGS, includeWatching: true }), ["Expansion", "Watched", "High A", "High B", "Low"]);
  assert.equal(games[0].name, "Low");
});

test("the row number is the Tablescore when there is one, even for a watched game", () => {
  assert.deepEqual(rowNumber(game("Brass", { scores: S91, bggRating: 8 }), DEFAULT_SETTINGS), { kind: "score", value: 9.1 });
  assert.deepEqual(rowNumber(game("Watched", { scores: S91, watchStage: "delivered", predictedScore: 7 }), DEFAULT_SETTINGS), { kind: "score", value: 9.1 });
});

test("a watched, unscored game's row number is its Predicted score, null without one even when it has a BGG rating", () => {
  assert.deepEqual(rowNumber(game("Bookwyrm", { watchStage: "reviews", predictedScore: 8.4, bggRating: 7 }), DEFAULT_SETTINGS), { kind: "predicted", value: 8.4 });
  assert.deepEqual(rowNumber(game("Bookwyrm", { watchStage: "reviews", bggRating: 7 }), DEFAULT_SETTINGS), { kind: "predicted", value: null });
});

test("an unwatched, unscored game's row number is its BGG rating, or none without one", () => {
  assert.deepEqual(rowNumber(game("Ark Nova", { bggRating: 8.2, scores: PARTIAL }), DEFAULT_SETTINGS), { kind: "bgg", value: 8.2 });
  assert.deepEqual(rowNumber(game("Unrated"), DEFAULT_SETTINGS), { kind: "none", value: null });
});
