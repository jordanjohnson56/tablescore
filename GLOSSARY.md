# Tablescore

A personal board game scoring app. Games are scored with a weighted rubric and compared against BoardGameGeek ratings.

## Language

### Scoring

**Tablescore**:
The final score for a game: 5 + (weighted average of the rubric criteria − 5) × stretch, clamped to 0–10, one decimal.
_Avoid_: rating (that word is reserved for BGG ratings)

**Rank**:
A game's place among the user's scored games, by Tablescore. Expansions and games the main list hides are left out, and ties share a place (1, 1, 3). It ignores the list's filters and search.

**Status**:
Where a game sits in the user's BGG collection (Owned, Preordered, Prev. owned, Wishlist, Want to play). It belongs to BGG and a sync overwrites it.
_Avoid_: using it for anything the app decides

**To score**:
A game that has been played, has no Tablescore yet and isn't marked Won't score.

**Update BGG**:
Going through the games whose Tablescore differs from their BGG rating, to type each score into BGG. It covers every game the main list shows, whatever its filters are.

### Watchlist

**Watchlist**:
The crowdfunded games the user is following but not backing, waiting for delivery and reviews before deciding whether to buy a used copy.

**Watching**:
A game is Watching when it has a watch stage. It is independent of its status: a watched game is often Wishlist on BGG.
_Avoid_: Watching status

**Watch stage**:
How far a watched game has progressed: Campaign live → Awaiting delivery → Delivered → Reviews out → Buy or Pass.

**Decided**:
A watched game whose stage is Buy or Pass. It stays on the watchlist for reference, but nothing checks on it any more.

**Predicted score**:
A Tablescore estimated from reviews, for a game the user hasn't played. It is kept apart from real rubric scores and is always labeled as predicted.
_Avoid_: projected score, expected score

**Target price**:
The most the user wants to pay for a used copy, with its currency.
_Avoid_: max price, budget

### Recommendations

**Recommendation**:
A game Claude nominated for the user to look at, shown with its predicted score. Up to five are shown at a time, from the newest finished run.
_Avoid_: suggestion

**Run**:
One pass of the recommender: Claude nominates games, each is matched to BGG and predicted, and the top five are ranked. A run is scheduled or started by Refresh now, and is kept with every nominee and why it was dropped. Scheduled runs pause after two failed runs in a row until one succeeds.

**Nominee**:
A game Claude put forward in a run, before matching, exclusion and prediction decided whether it is shown.

**Daily prediction cap**:
The most Claude conversations the app starts in any 24 hours: each prediction and each run's nomination counts as one, failed or not.

**Not interested**:
A game the user dismissed from the recommendations. It is never nominated or shown again until the user undoes it in Settings.
_Avoid_: hidden, blocked
