// Black Tide — game rules. Pure logic, no DOM. Works in the browser (window.BT) and Node (require).
(function (root) {
  'use strict';

  const SUITS = ['anchor', 'compass', 'lantern', 'coin'];
  const SUIT_INFO = {
    anchor: { name: 'Anchors', icon: '⚓' },
    compass: { name: 'Compasses', icon: '🧭' },
    lantern: { name: 'Lanterns', icon: '🏮' },
    coin: { name: 'Coins', icon: '🪙' },
  };
  const SPECIAL_INFO = {
    cannon: { name: 'Cannon', icon: '💣', count: 2, text: 'Beats every number card. If two Cannons are played, the first one wins.' },
    fog: { name: 'Fog', icon: '🌫️', count: 3, text: 'Always loses. Only if every card in the trick is Fog does the first Fog win.' },
    mutiny: { name: 'Mutiny', icon: '🏴', count: 1, text: 'Flips the trick: Cannons do nothing and the LOWEST number card wins, whatever its suit. With no number cards in the trick, Mutiny wins.' },
  };
  const MIN_PLAYERS = 2;
  const BID_TIMES = [15, 20, 30, 45, 60, 90];
  const DEFAULT_BID_SECONDS = 30;
  const REVEAL_MS = 2500;
  const MAX_PLAYERS = 8;
  const DECK_SIZE = SUITS.length * 13 + 2 + 3 + 1; // 58

  function makeDeck() {
    const deck = [];
    for (const suit of SUITS) for (let rank = 1; rank <= 13; rank++) deck.push({ id: `${suit}-${rank}`, kind: 'num', suit, rank });
    for (const kind of Object.keys(SPECIAL_INFO)) for (let i = 1; i <= SPECIAL_INFO[kind].count; i++) deck.push({ id: `${kind}-${i}`, kind });
    return deck;
  }

  function shuffle(arr, rng = Math.random) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  const maxRoundsFor = (n) => Math.min(10, Math.floor(DECK_SIZE / n));

  function newGame() {
    return {
      phase: 'lobby', players: [], round: 0, maxRounds: 0, dealer: -1,
      bidSeconds: DEFAULT_BID_SECONDS, bidDeadline: 0, autoBids: [],
      hands: {}, trumpCard: null, trump: null, bids: {}, tricksWon: {},
      turn: 0, trick: [], trickWinner: null, lastTrick: null, scores: {}, history: [],
    };
  }

  function addPlayer(state, { id, name, bot = false }) {
    if (state.phase !== 'lobby') return 'The game has already started.';
    if (state.players.length >= MAX_PLAYERS) return `The table is full (${MAX_PLAYERS} players).`;
    if (state.players.some((p) => p.id === id)) return 'Already seated.';
    state.players.push({ id, name: String(name || 'Sailor').slice(0, 16), bot, connected: true });
    return null;
  }

  function removePlayer(state, id) {
    if (state.phase !== 'lobby') return 'Players can only be removed in the lobby.';
    state.players = state.players.filter((p) => p.id !== id);
    return null;
  }

  const idx = (state, pid) => state.players.findIndex((p) => p.id === pid);
  const currentId = (state) => (state.players[state.turn] || {}).id;

  function startGame(state, rng) {
    const n = state.players.length;
    if (n < MIN_PLAYERS) return `Need at least ${MIN_PLAYERS} players.`;
    state.maxRounds = maxRoundsFor(n);
    state.round = 0;
    state.dealer = Math.floor((rng || Math.random)() * n);
    state.history = [];
    state.scores = {};
    for (const p of state.players) state.scores[p.id] = 0;
    startRound(state, rng);
    return null;
  }

  function startRound(state, rng, now = Date.now()) {
    const n = state.players.length;
    state.round++;
    state.dealer = (state.dealer + 1) % n;
    const deck = shuffle(makeDeck(), rng);
    state.hands = {};
    state.players.forEach((p, i) => {
      state.hands[p.id] = sortHand(deck.slice(i * state.round, (i + 1) * state.round));
    });
    state.trumpCard = deck[n * state.round] || null;
    state.trump = state.trumpCard && state.trumpCard.kind === 'num' ? state.trumpCard.suit : null;
    state.bids = {};
    state.tricksWon = {};
    for (const p of state.players) { state.bids[p.id] = null; state.tricksWon[p.id] = 0; }
    state.trick = [];
    state.trickWinner = null;
    state.lastTrick = null;
    state.phase = 'bidding';
    state.bidDeadline = now + state.bidSeconds * 1000;
    state.autoBids = [];
    state.turn = (state.dealer + 1) % n;
  }

  // Everyone bids at once; this is who still has to.
  const missingBids = (state) => state.players.filter((p) => state.bids[p.id] === null).map((p) => p.id);

  function sortHand(hand) {
    const order = { cannon: 0, mutiny: 1, fog: 6 };
    const key = (c) => (c.kind === 'num' ? 2 + SUITS.indexOf(c.suit) : order[c.kind]);
    return hand.sort((a, b) => key(a) - key(b) || (b.rank || 0) - (a.rank || 0));
  }

  function ledSuit(trick) {
    const first = trick.find((p) => p.card.kind === 'num');
    return first ? first.card.suit : null;
  }

  function legalCards(state, pid) {
    const hand = state.hands[pid] || [];
    const led = ledSuit(state.trick);
    if (led && hand.some((c) => c.kind === 'num' && c.suit === led)) {
      return hand.filter((c) => c.kind !== 'num' || c.suit === led);
    }
    return hand.slice();
  }

  // Returns the index (into plays) of the winning play.
  function trickWinnerIndex(plays, trump) {
    const at = (pred) => plays.findIndex(pred);
    const nums = plays.map((p, i) => ({ c: p.card, i })).filter((x) => x.c.kind === 'num');
    const best = (list, cmp) => list.reduce((a, b) => (cmp(b, a) ? b : a)).i;
    if (at((p) => p.card.kind === 'mutiny') >= 0) {
      if (nums.length) return best(nums, (b, a) => b.c.rank < a.c.rank);
      return at((p) => p.card.kind === 'mutiny');
    }
    const cannon = at((p) => p.card.kind === 'cannon');
    if (cannon >= 0) return cannon;
    if (nums.length) {
      const trumps = trump ? nums.filter((x) => x.c.suit === trump) : [];
      if (trumps.length) return best(trumps, (b, a) => b.c.rank > a.c.rank);
      const led = nums[0].c.suit;
      return best(nums.filter((x) => x.c.suit === led), (b, a) => b.c.rank > a.c.rank);
    }
    return 0; // all Fog
  }

  // Bid 1+: exact = +20 per trick, otherwise -10 per trick off.
  // Bid 0: no tricks = +10 x cards dealt this round, otherwise -10 x cards dealt.
  function scoreFor(bid, won, round) {
    if (bid === 0) return won === 0 ? 10 * round : -10 * round;
    return bid === won ? 20 * won : -10 * Math.abs(bid - won);
  }

  // Applies a player action. Returns an error string, or null on success.
  function applyAction(state, pid, action, rng) {
    const n = state.players.length;
    switch (action && action.type) {
      case 'start':
        if (state.phase !== 'lobby' && state.phase !== 'gameOver') return 'Game already running.';
        return startGame(state, rng);

      case 'setTimer': {
        if (state.phase !== 'lobby' && state.phase !== 'gameOver') return 'Change the timer between games.';
        const v = Number(action.value);
        if (!BID_TIMES.includes(v)) return 'Invalid timer.';
        state.bidSeconds = v;
        return null;
      }

      case 'bid': {
        if (state.phase !== 'bidding') return 'Bidding is closed.';
        if (!(pid in state.bids)) return 'You are not at this table.';
        if (state.bids[pid] !== null) return 'You already bid.';
        const v = Number(action.value);
        if (!Number.isInteger(v) || v < 0 || v > state.round) return 'Invalid bid.';
        state.bids[pid] = v;
        if (missingBids(state).length === 0) state.phase = 'reveal';
        return null;
      }

      case 'bidTimeout': {
        if (state.phase !== 'bidding') return 'Bidding is closed.';
        for (const id of missingBids(state)) {
          state.bids[id] = botBid(state, id).value;
          state.autoBids.push(id);
        }
        state.phase = 'reveal';
        return null;
      }

      case 'startPlay':
        if (state.phase !== 'reveal') return 'Bids are not revealed yet.';
        state.phase = 'playing';
        state.turn = (state.dealer + 1) % n;
        return null;

      case 'play': {
        if (state.phase !== 'playing') return 'Not playing now.';
        if (currentId(state) !== pid) return 'Not your turn.';
        const card = legalCards(state, pid).find((c) => c.id === action.cardId);
        if (!card) return 'You must follow the led suit if you can.';
        state.hands[pid] = state.hands[pid].filter((c) => c.id !== card.id);
        state.trick.push({ pid, card });
        if (state.trick.length === n) {
          state.trickWinner = state.trick[trickWinnerIndex(state.trick, state.trump)].pid;
          state.phase = 'trickEnd';
        } else {
          state.turn = (state.turn + 1) % n;
        }
        return null;
      }

      case 'collect': {
        if (state.phase !== 'trickEnd') return 'No trick to collect.';
        const w = state.trickWinner;
        state.tricksWon[w]++;
        state.lastTrick = { plays: state.trick, winner: w };
        state.trick = [];
        state.trickWinner = null;
        state.turn = idx(state, w);
        if (state.players.every((p) => state.hands[p.id].length === 0)) {
          const rows = {};
          for (const p of state.players) {
            const bid = state.bids[p.id], won = state.tricksWon[p.id], pts = scoreFor(bid, won, state.round);
            state.scores[p.id] += pts;
            rows[p.id] = { bid, won, pts };
          }
          state.history.push({ round: state.round, rows });
          state.phase = state.round >= state.maxRounds ? 'gameOver' : 'roundEnd';
        } else {
          state.phase = 'playing';
        }
        return null;
      }

      case 'abort': {
        if (state.phase === 'lobby') return 'No game is running.';
        // back to the lobby with the same crew; anyone who left is dropped
        const fresh = newGame();
        fresh.bidSeconds = state.bidSeconds;
        fresh.players = state.players.filter((p) => p.connected);
        Object.assign(state, fresh);
        return null;
      }

      case 'next':
        if (state.phase !== 'roundEnd') return 'Round is not over.';
        startRound(state, rng);
        return null;

      default:
        return 'Unknown action.';
    }
  }

  // The player whose card the game is waiting on (bidding is simultaneous, so null then).
  function waitingOn(state) {
    return state.phase === 'playing' ? currentId(state) : null;
  }

  // What a given player is allowed to see.
  function viewFor(state, pid, now = Date.now()) {
    const myTurn = waitingOn(state) === pid;
    const hideBids = state.phase === 'bidding';
    return {
      phase: state.phase, round: state.round, maxRounds: state.maxRounds, me: pid,
      dealerId: (state.players[state.dealer] || {}).id || null,
      turnId: waitingOn(state),
      // who opens the current (or, while bidding, the first) trick
      leaderId: state.phase === 'lobby' ? null
        : state.trick.length ? state.trick[0].pid
        : state.phase === 'playing' ? currentId(state)
        : state.phase === 'bidding' || state.phase === 'reveal' ? (state.players[(state.dealer + 1) % state.players.length] || {}).id
        : null,
      players: state.players.map((p) => ({
        id: p.id, name: p.name, bot: p.bot, connected: p.connected,
        handCount: (state.hands[p.id] || []).length,
        bid: hideBids && p.id !== pid ? null : state.bids[p.id] ?? null,
        hasBid: state.bids[p.id] != null, autoBid: state.autoBids.includes(p.id), won: state.tricksWon[p.id] ?? 0, score: state.scores[p.id] ?? 0,
      })),
      trumpCard: state.trumpCard, trump: state.trump,
      myHand: state.hands[pid] || [],
      legalIds: myTurn && state.phase === 'playing' ? legalCards(state, pid).map((c) => c.id) : [],
      bidSeconds: state.bidSeconds,
      bidMsLeft: state.phase === 'bidding' ? Math.max(0, state.bidDeadline - now) : 0,
      trick: state.trick, trickWinner: state.trickWinner, lastTrick: state.lastTrick,
      // who would take the trick if it ended right now
      takingId: state.trick.length ? state.trick[trickWinnerIndex(state.trick, state.trump)].pid : null,
      history: state.history,
    };
  }

  // ---------- Simple bots ----------
  function strength(card, trump) {
    if (card.kind === 'fog') return 0;
    if (card.kind === 'mutiny') return 15;
    if (card.kind === 'cannon') return 40;
    return card.rank + (card.suit === trump ? 20 : 0);
  }

  function botBid(state, pid) {
    const hand = state.hands[pid];
    let est = 0;
    for (const c of hand) {
      if (c.kind === 'cannon') est += 0.9;
      else if (c.kind === 'mutiny') est += 0.4;
      else if (c.kind === 'num' && c.suit === state.trump) est += c.rank >= 9 ? 0.8 : 0.3;
      else if (c.kind === 'num' && c.rank >= 12) est += 0.5;
    }
    const bid = Math.max(0, Math.min(state.round, Math.round(est)));
    return { type: 'bid', value: bid };
  }

  function botPlay(state, pid) {
    const legal = legalCards(state, pid);
    const wantMore = state.tricksWon[pid] < state.bids[pid];
    const wouldWin = (c) => {
      const plays = state.trick.concat([{ pid, card: c }]);
      return plays[trickWinnerIndex(plays, state.trump)].pid === pid;
    };
    const s = (c) => strength(c, state.trump);
    const winners = legal.filter(wouldWin).sort((a, b) => s(a) - s(b));
    const losers = legal.filter((c) => !wouldWin(c)).sort((a, b) => s(a) - s(b));
    let card;
    if (wantMore) card = winners[0] || losers[0];
    else card = losers[losers.length - 1] || winners[0];
    return { type: 'play', cardId: card.id };
  }

  function botAction(state, pid) {
    if (state.phase === 'bidding') return botBid(state, pid);
    if (state.phase === 'playing') return botPlay(state, pid);
    return null;
  }

  const BT = {
    SUITS, SUIT_INFO, SPECIAL_INFO, MIN_PLAYERS, MAX_PLAYERS, BID_TIMES, REVEAL_MS, missingBids,
    makeDeck, shuffle, maxRoundsFor, newGame, addPlayer, removePlayer, applyAction,
    legalCards, trickWinnerIndex, scoreFor, waitingOn, viewFor, botAction,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = BT;
  else root.BT = BT;
})(typeof window !== 'undefined' ? window : globalThis);
