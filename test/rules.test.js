const BT = require('../game.js');
const assert = require('assert');

// Card from id like "gem-7" or "cannon-1"
const c = (id) => { const [k, r] = id.split('-'); return BT.SUITS.includes(k) ? { id, kind: 'num', suit: k, rank: +r } : { id, kind: k }; };
// Build a trick the way the game does (so Ghost Ships copy correctly).
// Lighthouse ids may carry a suit ("lighthouse-1:gem").
function trick(ids) {
  const plays = [];
  ids.forEach((raw, i) => { const [id, opt] = raw.split(':'); plays.push(BT.makePlay(plays, 'p' + i, c(id), opt)); });
  return plays;
}
const W = (ids, trump = 'anchor') => BT.trickWinnerIndex(trick(ids), trump);

// --- basics: black Anchors always trump, 1-14
assert.strictEqual(W(['coin-5', 'coin-14', 'gem-13']), 1, 'highest of led suit');
assert.strictEqual(W(['coin-14', 'anchor-1', 'coin-13']), 1, 'any anchor beats other suits');
assert.strictEqual(W(['anchor-3', 'anchor-14']), 1, 'highest anchor');
assert.strictEqual(BT.makeDeck().length, 73);
assert.strictEqual(BT.makeDeck().filter((x) => x.kind === 'num').length, 56);

// --- old specials
assert.strictEqual(W(['anchor-14', 'cannon-1', 'cannon-2']), 1, 'first cannon');
assert.strictEqual(W(['cannon-1', 'gem-9', 'mutiny-1', 'coin-3']), 3, 'mutiny: lowest number wins');
assert.strictEqual(W(['cannon-1', 'mutiny-1', 'fog-1']), 1, 'mutiny with no numbers wins');
assert.strictEqual(W(['fog-1', 'fog-2']), 0, 'all fog: first wins');
assert.strictEqual(W(['fog-1', 'parrot-2', 'parrot-7']), 2, 'fog lead, next number sets suit');

// --- Lighthouse: chooses trump (resolution uses the new trump), can't win itself
assert.strictEqual(W(['coin-4', 'anchor-2', 'gem-3'], 'gem'), 2, 'after lighthouse picks gem, gems are trump and anchors are not');
assert.strictEqual(W(['lighthouse-1:gem', 'fog-1']), 0, 'only non-winning cards: first takes it');
assert.strictEqual(W(['lighthouse-1:gem', 'coin-2']), 1, 'lighthouse never beats a number');

// --- Ghost Ship copies the previous card; ties go to the earlier card
assert.strictEqual(W(['cannon-1', 'ghost-1']), 0, 'ghost copies cannon, first cannon wins');
assert.strictEqual(W(['gem-5', 'gem-14', 'ghost-1']), 1, 'ghost copies 14 but earlier 14 wins tie');
assert.strictEqual(W(['ghost-1', 'coin-2']), 1, 'ghost led = fog');
assert.strictEqual(W(['gem-5', 'anchor-9', 'ghost-1', 'anchor-10']), 3, 'ghost copies anchor 9, anchor 10 beats it');
assert.strictEqual(W(['coin-5', 'mutiny-1', 'ghost-1', 'coin-9']), 0, 'ghost copies mutiny: still lowest number wins');
assert.strictEqual(W(['coin-5', 'ghost-1', 'ghost-2']), 0, 'ghost copies ghost copy of coin 5');

// --- Boarding Party
assert.strictEqual(W(['cannon-1', 'boarding-1', 'anchor-14']), 1, 'boarding party after a cannon wins');
assert.strictEqual(W(['boarding-1', 'cannon-1']), 0, 'boarding party before the cannon also wins');
assert.strictEqual(W(['boarding-1', 'coin-2']), 1, 'boarding party without cannon = fog');
assert.strictEqual(W(['cannon-1', 'boarding-1', 'boarding-2']), 1, 'first boarding party wins');
assert.strictEqual(W(['cannon-1', 'ghost-1']), 0, 'ghost copy of cannon: first cannon still wins');
assert.strictEqual(W(['cannon-1', 'boarding-1', 'ghost-1']), 1, 'ghost copying boarding party: earlier boarding wins');
assert.strictEqual(W(['coin-3', 'cannon-1', 'boarding-1', 'mutiny-1']), 0, 'mutiny switches off cannons and boarding');

// --- Trident: above other suits, below trump, loses to Cannon / Boarding Party
assert.strictEqual(W(['coin-14', 'trident-1', 'gem-13']), 1, 'trident beats non-trump numbers');
assert.strictEqual(W(['coin-14', 'trident-1', 'anchor-1']), 2, 'any trump beats trident');
assert.strictEqual(W(['coin-2', 'trident-1', 'anchor-1'], 'coin'), 0, 'lighthouse trump (coin) beats trident');
assert.strictEqual(W(['trident-1', 'cannon-1']), 1, 'cannon beats trident');
assert.strictEqual(W(['trident-1', 'cannon-1', 'boarding-1']), 2, 'boarding beats cannon, so trident loses too');
assert.strictEqual(W(['boarding-1', 'trident-1']), 1, 'no cannon: boarding is fog, trident wins');
assert.strictEqual(W(['trident-1', 'trident-2', 'gem-3']), 0, 'first trident wins');
assert.strictEqual(W(['coin-9', 'trident-1', 'mutiny-1', 'coin-4']), 3, 'mutiny switches off trident');
assert.strictEqual(W(['coin-9', 'calm-1', 'trident-1', 'coin-4']), 0, 'calm seas switches off trident');
assert.strictEqual(W(['coin-9', 'trident-1', 'ghost-1']), 1, 'ghost copying trident: earlier trident wins');
assert.strictEqual(W(['trident-1', 'fog-1']), 0, 'trident beats fog');

// --- Whirlpool sinks, Calm Seas cancels specials; the first of the two counts
assert.strictEqual(W(['anchor-14', 'whirlpool-1', 'cannon-1']), -1, 'whirlpool sinks the trick');
assert.strictEqual(W(['cannon-1', 'coin-3', 'calm-1', 'coin-9', 'anchor-14']), 3, 'calm: specials off, trump ignored, highest of led');
assert.strictEqual(W(['calm-1', 'fog-1']), 0, 'calm with no numbers: first card');
assert.strictEqual(W(['coin-3', 'whirlpool-1', 'calm-1']), -1, 'whirlpool first beats calm');
assert.strictEqual(W(['coin-3', 'calm-1', 'whirlpool-1', 'coin-4']), 3, 'calm first cancels whirlpool');
assert.strictEqual(W(['coin-3', 'whirlpool-1', 'ghost-1']), -1, 'ghost copying whirlpool still sinks');

// --- scoring
assert.strictEqual(BT.scoreFor(3, 3, 5), 60);
assert.strictEqual(BT.scoreFor(2, 5, 7), -30);
assert.strictEqual(BT.scoreFor(4, 1, 7), -30);
assert.strictEqual(BT.scoreFor(0, 0, 6), 60);
assert.strictEqual(BT.scoreFor(0, 2, 6), -60);

// --- scripted round: capture bonus, whirlpool lead, riptide direction
function rigged(hands, bids) {
  const s = BT.newGame();
  Object.keys(hands).forEach((id) => BT.addPlayer(s, { id, name: id }));
  BT.applyAction(s, 'a', { type: 'start' });
  s.dealer = s.players.length - 1; // last player deals, so 'a' leads
  s.round = hands.a.length;
  for (const id in hands) s.hands[id] = hands[id].map(c);
  for (const id in bids) BT.applyAction(s, id, { type: 'bid', value: bids[id] });
  BT.applyAction(s, null, { type: 'startPlay' });
  return s;
}
const play = (s, pid, id, suit) => { const e = BT.applyAction(s, pid, { type: 'play', cardId: id, suit }); assert.strictEqual(e, null, e); };
const collect = (s) => assert.strictEqual(BT.applyAction(s, null, { type: 'collect' }), null);

{ // a leads; riptide reverses; whirlpool sinks; bonus only on exact bid
  const s = rigged({ a: ['anchor-14', 'coin-2'], b: ['riptide-1', 'coin-14'], c: ['coin-3', 'whirlpool-1'] }, { a: 1, b: 0, c: 0 });
  assert.strictEqual(BT.waitingOn(s), 'a');
  play(s, 'a', 'anchor-14'); play(s, 'b', 'riptide-1'); play(s, 'c', 'coin-3');
  assert.strictEqual(s.trickWinner, 'a'); collect(s);
  assert.strictEqual(s.dir, -1, 'riptide reversed play');
  assert.strictEqual(s.bonus.a, 20, 'black 14 bonus');
  assert.strictEqual(BT.waitingOn(s), 'a');
  play(s, 'a', 'coin-2');
  assert.strictEqual(BT.waitingOn(s), 'c', 'reversed: a -> c');
  play(s, 'c', 'whirlpool-1'); play(s, 'b', 'coin-14');
  assert.strictEqual(s.trickSunk, true); collect(s);
  const r = s.history[0].rows;
  assert.deepStrictEqual(r.a, { bid: 1, won: 1, bonus: 20, pts: 40 });
  assert.deepStrictEqual(r.b, { bid: 0, won: 0, bonus: 0, pts: 20 });
}
{ // cannon capture: +20 each for the trick winner (exact bid only); ghost copies don't count
  const s = rigged({ a: ['cannon-1', 'coin-2'], b: ['cannon-2', 'coin-3'], c: ['ghost-1', 'coin-4'] }, { a: 1, b: 0, c: 1 });
  play(s, 'a', 'cannon-1'); play(s, 'b', 'cannon-2'); play(s, 'c', 'ghost-1');
  assert.strictEqual(s.trickWinner, 'a'); collect(s);
  assert.strictEqual(s.bonus.a, 40, 'two real cannons captured');
  play(s, 'a', 'coin-2'); play(s, 'b', 'coin-3'); play(s, 'c', 'coin-4'); collect(s);
  assert.deepStrictEqual(s.history[0].rows.a, { bid: 1, won: 1, bonus: 40, pts: 60 });
  assert.strictEqual(s.history[0].rows.c.bonus, 0);
}
{ // lighthouse needs a suit and changes trump for the rest of the round
  const s = rigged({ a: ['lighthouse-1', 'gem-2'], b: ['coin-9', 'anchor-14'] }, { a: 1, b: 1 });
  assert.notStrictEqual(BT.applyAction(s, 'a', { type: 'play', cardId: 'lighthouse-1' }), null);
  play(s, 'a', 'lighthouse-1', 'gem'); play(s, 'b', 'coin-9');
  assert.strictEqual(s.trump, 'gem'); assert.strictEqual(s.trickWinner, 'b'); collect(s);
  play(s, 'b', 'anchor-14'); play(s, 'a', 'gem-2');
  assert.strictEqual(s.trickWinner, 'a', 'gem 2 is trump now, beats black 14');
}
{ // sunk trick: player after the whirlpool leads
  const s = rigged({ a: ['whirlpool-1', 'coin-1'], b: ['coin-5', 'coin-6'], c: ['gem-3', 'gem-4'] }, { a: 0, b: 0, c: 0 });
  play(s, 'a', 'whirlpool-1'); play(s, 'b', 'coin-5'); play(s, 'c', 'gem-3'); collect(s);
  assert.strictEqual(BT.waitingOn(s), 'b');
  assert.deepStrictEqual(Object.values(s.tricksWon), [0, 0, 0]);
}

// --- trump setting and trump-14 bonus
{
  const s = BT.newGame();
  ['a', 'b'].forEach((id) => BT.addPlayer(s, { id, name: id }));
  assert.notStrictEqual(BT.applyAction(s, 'a', { type: 'setTrump', value: 'purple' }), null);
  assert.strictEqual(BT.applyAction(s, 'a', { type: 'setTrump', value: 'gem' }), null);
  BT.applyAction(s, 'a', { type: 'start' });
  assert.strictEqual(s.trump, 'gem'); assert.strictEqual(BT.viewFor(s, 'a').baseTrump, 'gem');
  assert.notStrictEqual(BT.applyAction(s, 'a', { type: 'setTrump', value: 'coin' }), null, 'locked during a game');
  BT.applyAction(s, 'a', { type: 'abort' });
  assert.strictEqual(s.trumpSetting, 'gem', 'trump setting survives abort');
  BT.applyAction(s, 'a', { type: 'setTrump', value: 'random' });
  const seen = new Set();
  for (let i = 0; i < 40; i++) { BT.applyAction(s, 'a', { type: 'start' }); seen.add(s.trump); BT.applyAction(s, 'a', { type: 'abort' }); }
  assert.strictEqual(seen.size, 4, 'random trump uses all suits');
}
{ // gem trump: gem 14 = +20, anchor 14 = +10
  const s = rigged({ a: ['gem-14', 'anchor-14'], b: ['gem-2', 'anchor-3'] }, { a: 2, b: 0 });
  s.trump = 'gem';
  play(s, 'a', 'gem-14'); play(s, 'b', 'gem-2'); collect(s);
  assert.strictEqual(s.bonus.a, 20);
  play(s, 'a', 'anchor-14'); play(s, 'b', 'anchor-3'); collect(s);
  assert.strictEqual(s.bonus.a, 30);
}
{ // lighthouse-changed trump counts at the time the trick is won
  const s = rigged({ a: ['lighthouse-1', 'coin-2'], b: ['coin-14', 'coin-3'] }, { a: 1, b: 1 });
  play(s, 'a', 'lighthouse-1', 'coin'); play(s, 'b', 'coin-14'); collect(s);
  assert.strictEqual(s.bonus.b, 20, 'coin 14 is the trump 14 after the lighthouse');
}

// --- deck settings
{
  const s = BT.newGame();
  assert.strictEqual(BT.applyAction(s, 'h', { type: 'setDeck', kind: 'whirlpool', count: 0 }), null);
  assert.strictEqual(BT.applyAction(s, 'h', { type: 'setDeck', kind: 'cannon', count: 4 }), null);
  assert.notStrictEqual(BT.applyAction(s, 'h', { type: 'setDeck', kind: 'cannon', count: 9 }), null);
  assert.notStrictEqual(BT.applyAction(s, 'h', { type: 'setDeck', kind: 'nope', count: 1 }), null);
  const d = BT.makeDeck(s.deckConfig);
  assert.strictEqual(d.filter((x) => x.kind === 'whirlpool').length, 0);
  assert.strictEqual(d.filter((x) => x.kind === 'cannon').length, 4);
  assert.strictEqual(new Set(d.map((x) => x.id)).size, d.length, 'unique ids');
  BT.applyAction(s, 'h', { type: 'setDeck', reset: true });
  assert.strictEqual(BT.deckSize(s.deckConfig), 73);
  // everything off: still enough cards for 8 players
  for (const k of Object.keys(BT.SPECIAL_INFO)) BT.applyAction(s, 'h', { type: 'setDeck', kind: k, count: 0 });
  assert.strictEqual(BT.maxRoundsFor(8, s.deckConfig), 7);
}

// --- full bot games for every table size, random deck settings
let seed = 1; const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
for (let n = 2; n <= 8; n++) for (let g = 0; g < 60; g++) {
  const s = BT.newGame();
  for (let i = 0; i < n; i++) BT.addPlayer(s, { id: 'p' + i, name: 'P' + i, bot: true });
  if (g % 3 === 0) for (const k of Object.keys(BT.SPECIAL_INFO)) BT.applyAction(s, 'p0', { type: 'setDeck', kind: k, count: Math.floor(rng() * 5) });
  assert.strictEqual(BT.applyAction(s, 'p0', { type: 'start' }, rng), null);
  let steps = 0, sunk = 0;
  while (s.phase !== 'gameOver') {
    assert(++steps < 10000, 'stuck');
    let err;
    if (s.phase === 'trickEnd') { sunk += s.trickSunk ? 1 : 0; err = BT.applyAction(s, null, { type: 'collect' }, rng); }
    else if (s.phase === 'roundEnd') err = BT.applyAction(s, null, { type: 'next' }, rng);
    else if (s.phase === 'reveal') err = BT.applyAction(s, null, { type: 'startPlay' }, rng);
    else if (s.phase === 'bidding') {
      const missing = BT.missingBids(s);
      if (missing.length) assert(BT.viewFor(s, missing[0]).players.every((p) => p.id === missing[0] || p.bid === null), 'bids hidden');
      if (g % 5 === 0 && missing.length < n) err = BT.applyAction(s, null, { type: 'bidTimeout' }, rng);
      else err = BT.applyAction(s, missing[0], BT.botAction(s, missing[0]), rng);
      if (!err && s.phase === 'bidding') assert.notStrictEqual(BT.applyAction(s, missing[0], { type: 'bid', value: 0 }), null, 'no double bid');
    } else {
      const pid = BT.waitingOn(s);
      err = BT.applyAction(s, pid, BT.botAction(s, pid), rng);
    }
    assert.strictEqual(err, null, err);
  }
  assert.strictEqual(s.history.length, BT.maxRoundsFor(n, s.deckConfig));
  const tricksTaken = s.history.reduce((a, h) => a + Object.values(h.rows).reduce((b, r) => b + r.won, 0), 0);
  const tricksPlayed = s.history.reduce((a, h) => a + h.round, 0);
  assert.strictEqual(tricksTaken + sunk, tricksPlayed, 'every trick is either won or sunk');
}

// --- timer settings and abort
const t = BT.newGame();
assert.strictEqual(BT.applyAction(t, 'x', { type: 'setTimer', value: 45 }), null);
assert.notStrictEqual(BT.applyAction(t, 'x', { type: 'setTimer', value: 7 }), null);
const a = BT.newGame();
['h', 'g', 'b'].forEach((id) => BT.addPlayer(a, { id, name: id }));
BT.applyAction(a, 'x', { type: 'setTimer', value: 60 });
BT.applyAction(a, 'x', { type: 'setDeck', kind: 'fog', count: 0 });
BT.applyAction(a, 'h', { type: 'start' });
a.players[1].connected = false;
assert.strictEqual(BT.applyAction(a, 'h', { type: 'abort' }), null);
assert.strictEqual(a.phase, 'lobby'); assert.strictEqual(a.players.length, 2); assert.strictEqual(a.bidSeconds, 60);
assert.strictEqual(a.deckConfig.fog, 0, 'deck settings survive abort');
assert.notStrictEqual(BT.applyAction(a, 'h', { type: 'abort' }), null);

console.log('all rules tests passed');
