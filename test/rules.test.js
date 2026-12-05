const BT = require('../game.js');
const assert = require('assert');
const c = (id) => { const [k, r] = id.split('-'); return BT.SUITS.includes(k) ? { id, kind: 'num', suit: k, rank: +r } : { id, kind: k }; };
const W = (ids, trump) => BT.trickWinnerIndex(ids.map((id, i) => ({ pid: 'p' + i, card: c(id) })), trump);

assert.strictEqual(W(['anchor-5', 'anchor-9', 'compass-13'], null), 1, 'highest of led suit');
assert.strictEqual(W(['anchor-5', 'coin-2', 'anchor-13'], 'coin'), 1, 'trump beats led');
assert.strictEqual(W(['anchor-13', 'cannon-1', 'cannon-2'], 'coin'), 1, 'first cannon');
assert.strictEqual(W(['cannon-1', 'anchor-9', 'mutiny-1', 'coin-3'], 'anchor'), 3, 'mutiny: lowest number wins');
assert.strictEqual(W(['cannon-1', 'mutiny-1', 'fog-1'], null), 1, 'mutiny with no numbers wins');
assert.strictEqual(W(['fog-1', 'fog-2'], null), 0, 'all fog: first wins');
assert.strictEqual(W(['fog-1', 'lantern-2', 'lantern-7'], null), 2, 'fog lead, next number sets suit');
assert.strictEqual(BT.scoreFor(3, 3, 5), 60);   // exact: +20 per trick
assert.strictEqual(BT.scoreFor(2, 5, 7), -30);  // 3 over: -10 each
assert.strictEqual(BT.scoreFor(4, 1, 7), -30);  // 3 under: -10 each
assert.strictEqual(BT.scoreFor(0, 0, 6), 60);   // zero made: +10 x cards
assert.strictEqual(BT.scoreFor(0, 2, 6), -60);  // zero missed: -10 x cards

// Full bot games for every table size
let seed = 1; const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
for (let n = 2; n <= 8; n++) for (let g = 0; g < 50; g++) {
  const s = BT.newGame();
  for (let i = 0; i < n; i++) BT.addPlayer(s, { id: 'p' + i, name: 'P' + i, bot: true });
  assert.strictEqual(BT.applyAction(s, 'p0', { type: 'start' }, rng), null);
  let steps = 0;
  while (s.phase !== 'gameOver') {
    assert(++steps < 5000, 'stuck');
    let err;
    if (s.phase === 'trickEnd') err = BT.applyAction(s, null, { type: 'collect' }, rng);
    else if (s.phase === 'roundEnd') err = BT.applyAction(s, null, { type: 'next' }, rng);
    else if (s.phase === 'reveal') err = BT.applyAction(s, null, { type: 'startPlay' }, rng);
    else if (s.phase === 'bidding') {
      const missing = BT.missingBids(s);
      // other players never see a bid before everyone has bid
      if (missing.length) assert(BT.viewFor(s, missing[0]).players.every((p) => p.id === missing[0] || p.bid === null));
      if (g % 5 === 0 && missing.length < n) err = BT.applyAction(s, null, { type: 'bidTimeout' }, rng);
      else err = BT.applyAction(s, missing[0], BT.botAction(s, missing[0]), rng);
      if (!err && s.phase === 'bidding') assert.notStrictEqual(BT.applyAction(s, missing[0], { type: 'bid', value: 0 }), null, 'no double bid');
    }
    else { const pid = BT.waitingOn(s); err = BT.applyAction(s, pid, BT.botAction(s, pid), rng); }
    assert.strictEqual(err, null, err);
  }
  assert.strictEqual(s.history.length, BT.maxRoundsFor(n));
  for (const h of s.history) assert.strictEqual(Object.values(h.rows).reduce((a, r) => a + r.won, 0), h.round);
}
// timer settings
const t = BT.newGame();
assert.strictEqual(BT.applyAction(t, 'x', { type: 'setTimer', value: 45 }), null);
assert.notStrictEqual(BT.applyAction(t, 'x', { type: 'setTimer', value: 7 }), null);
console.log('all rules tests passed');

// host can end a running game: everyone back to the lobby, disconnected players dropped
const a = BT.newGame();
['h', 'g', 'b'].forEach((id) => BT.addPlayer(a, { id, name: id }));
BT.applyAction(a, 'x', { type: 'setTimer', value: 60 });
BT.applyAction(a, 'h', { type: 'start' });
a.players[1].connected = false;
assert.strictEqual(BT.applyAction(a, 'h', { type: 'abort' }), null);
assert.strictEqual(a.phase, 'lobby'); assert.strictEqual(a.players.length, 2); assert.strictEqual(a.bidSeconds, 60);
assert.notStrictEqual(BT.applyAction(a, 'h', { type: 'abort' }), null);
console.log('abort test passed');
