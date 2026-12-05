// Black Tide — game rules. Pure logic, no DOM. Works in the browser (window.BT) and Node (require).
(function (root) {
  'use strict';

  // Anchors (black) are always trump unless a Lighthouse changes it for the round.
  const SUITS = ['anchor', 'coin', 'gem', 'parrot'];
  const BASE_TRUMP = 'anchor'; // default; the host can pick another suit or 'random' (new suit each round)
  const TRUMP_SETTINGS = [...['anchor', 'coin', 'gem', 'parrot'], 'random'];
  const SUIT_INFO = {
    anchor: { name: 'Anchors', color: 'black', icon: '⚓' },
    coin: { name: 'Coins', color: 'yellow', icon: '🪙' },
    gem: { name: 'Gems', color: 'blue', icon: '💎' },
    parrot: { name: 'Parrots', color: 'green', icon: '🦜' },
  };
  const MAX_RANK = 14;
  const SPECIAL_INFO = {
    cannon: { name: 'Cannon', icon: '💣', count: 2, text: 'Beats every number card. If two are played, the first one wins.' },
    boarding: { name: 'Boarding Party', icon: '🪝', count: 2, text: 'Beats Cannons, trump, and all number cards, but loses to Trident. If two are played, the first wins.' },
    trident: { name: 'Trident', icon: '🔱', count: 2, text: 'Beats Boarding Parties and every number card except trump. Loses to trump and Cannons. If two are played, the first wins.' },
    fog: { name: 'Fog', icon: '🌫️', count: 3, text: 'Always loses. A safe way to get rid of a card.' },
    mutiny: { name: 'Mutiny', icon: '🏴', count: 1, text: 'Cannons, Boarding Parties and Tridents do nothing, and the LOWEST number card wins, whatever its suit. With no number cards, Mutiny wins.' },
    lighthouse: { name: 'Lighthouse', icon: '🗼', count: 2, text: 'Pick the trump suit for the rest of the round, starting with this trick. Can’t win the trick itself.' },
    ghost: { name: 'Ghost Ship', icon: '👻', count: 2, text: 'Copies the card played just before it (on a tie, the earlier card wins). Played first, it acts as Fog.' },
    riptide: { name: 'Riptide', icon: '🌊', count: 1, text: 'From the next trick on, play goes the other way around. Can’t win the trick itself.' },
    whirlpool: { name: 'Whirlpool', icon: '🌀', count: 1, text: 'The trick sinks and nobody gets it. The player after the Whirlpool leads next.' },
    calm: { name: 'Calm Seas', icon: '🌅', count: 1, text: 'All special cards in this trick do nothing. Highest card of the led suit wins, trump ignored.' },
  };
  // Whirlpool vs Calm Seas: whichever is played first counts and cancels the other.
  // For capturing a 14, only if your bid is exact: the trump 14 (trump at the time) is worth more.
  const TRUMP_14_BONUS = 20;
  const OTHER_14_BONUS = 10;
  const CANNON_BONUS = 20; // for each Cannon in a trick you win, only if your bid is exact

  const MIN_PLAYERS = 2;
  const MAX_PLAYERS = 8;
  const BID_TIMES = [15, 20, 30, 45, 60, 90];
  const DEFAULT_BID_SECONDS = 30;
  const REVEAL_MS = 2500;
  const MAX_SPECIAL_COPIES = 7;
  // The host can change how many of each special card are in the deck (0 = off).
  const defaultDeckConfig = () => Object.fromEntries(Object.entries(SPECIAL_INFO).map(([k, s]) => [k, s.count]));
  const deckSize = (config = defaultDeckConfig()) => SUITS.length * MAX_RANK + Object.values(config).reduce((a, b) => a + b, 0);

  function makeDeck(config = defaultDeckConfig()) {
    const deck = [];
    for (const suit of SUITS) for (let rank = 1; rank <= MAX_RANK; rank++) deck.push({ id: `${suit}-${rank}`, kind: 'num', suit, rank });
    for (const kind of Object.keys(SPECIAL_INFO)) for (let i = 1; i <= (config[kind] || 0); i++) deck.push({ id: `${kind}-${i}`, kind });
    return deck;
  }

  function shuffle(arr, rng = Math.random) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  const maxRoundsFor = (n, config) => Math.min(10, Math.floor(deckSize(config) / n));

  function newGame() {
    return {
      phase: 'lobby', players: [], round: 0, maxRounds: 0, dealer: -1,
      bidSeconds: DEFAULT_BID_SECONDS, bidDeadline: 0, autoBids: [], deckConfig: defaultDeckConfig(),
      trumpSetting: BASE_TRUMP, roundTrump: BASE_TRUMP,
      hands: {}, trump: BASE_TRUMP, dir: 1, bids: {}, tricksWon: {}, bonus: {},
      turn: 0, trick: [], trickWinner: null, trickSunk: false, lastTrick: null, scores: {}, history: [],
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
  const step = (state, from) => (from + state.dir + state.players.length) % state.players.length;

  function startGame(state, rng) {
    const n = state.players.length;
    if (n < MIN_PLAYERS) return `Need at least ${MIN_PLAYERS} players.`;
    state.maxRounds = maxRoundsFor(n, state.deckConfig);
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
    const deck = shuffle(makeDeck(state.deckConfig), rng);
    state.hands = {};
    state.players.forEach((p, i) => {
      state.hands[p.id] = sortHand(deck.slice(i * state.round, (i + 1) * state.round));
    });
    state.roundTrump = state.trumpSetting === 'random' ? SUITS[Math.floor((rng || Math.random)() * SUITS.length)] : state.trumpSetting;
    state.trump = state.roundTrump;
    state.dir = 1;
    state.bids = {};
    state.tricksWon = {};
    state.bonus = {};
    for (const p of state.players) { state.bids[p.id] = null; state.tricksWon[p.id] = 0; state.bonus[p.id] = 0; }
    state.trick = [];
    state.trickWinner = null;
    state.trickSunk = false;
    state.lastTrick = null;
    state.phase = 'bidding';
    state.bidDeadline = now + state.bidSeconds * 1000;
    state.autoBids = [];
    state.turn = (state.dealer + 1) % n;
  }

  // Everyone bids at once; this is who still has to.
  const missingBids = (state) => state.players.filter((p) => state.bids[p.id] === null).map((p) => p.id);

  function sortHand(hand) {
    const order = { cannon: 0, boarding: 1, trident: 2, mutiny: 3, ghost: 4, calm: 5, whirlpool: 6, lighthouse: 11, riptide: 12, fog: 13 };
    const key = (c) => (c.kind === 'num' ? 7 + SUITS.indexOf(c.suit) : order[c.kind]);
    return hand.sort((a, b) => key(a) - key(b) || (b.rank || 0) - (a.rank || 0));
  }

  // What a play counts as when resolving the trick (a Ghost Ship counts as what it copied).
  const eff = (play) => play.as || play.card;

  function ledSuit(trick) {
    const first = trick.find((p) => eff(p).kind === 'num');
    return first ? eff(first).suit : null;
  }

  function legalCards(state, pid) {
    const hand = state.hands[pid] || [];
    const led = ledSuit(state.trick);
    if (led && hand.some((c) => c.kind === 'num' && c.suit === led)) {
      return hand.filter((c) => c.kind !== 'num' || c.suit === led);
    }
    return hand.slice();
  }

  // Builds the trick entry for playing `card` now.
  function makePlay(trick, pid, card, suit) {
    const play = { pid, card };
    if (card.kind === 'ghost') {
      const prev = trick[trick.length - 1];
      play.as = prev ? { ...eff(prev) } : { kind: 'fog' };
    }
    if (card.kind === 'lighthouse') play.suit = suit;
    return play;
  }

  // Index (into plays) of the winning play, or -1 if a Whirlpool sinks the trick.
  function trickWinnerIndex(plays, trump) {
    const kinds = plays.map((p) => eff(p).kind);
    const first = (k) => kinds.indexOf(k);
    const nums = plays.map((p, i) => ({ c: eff(p), i })).filter((x) => x.c.kind === 'num');
    const best = (list, better) => list.reduce((a, b) => (better(b, a) ? b : a)).i;
    const highest = (list) => best(list, (b, a) => b.c.rank > a.c.rank);
    const ofLed = () => nums.filter((x) => x.c.suit === nums[0].c.suit);

    const w = first('whirlpool'), calm = first('calm');
    if (w >= 0 && (calm < 0 || w < calm)) return -1;
    if (calm >= 0) return nums.length ? highest(ofLed()) : 0;

    if (first('mutiny') >= 0) return nums.length ? best(nums, (b, a) => b.c.rank < a.c.rank) : first('mutiny');

    const cannon = first('cannon');
    const boarding = first('boarding');
    const trident = first('trident');

    // Boarding Party beats everything (Cannons, Trump, Numbers) unless a Trident is in the trick
    if (boarding >= 0 && trident < 0) return boarding;

    // Cannon beats Trident, Trump, and Numbers
    if (cannon >= 0) return cannon;

    // Trump beats Trident and non-trump numbers
    const trumps = nums.filter((x) => x.c.suit === trump);
    if (trumps.length) return highest(trumps);

    // Trident beats Boarding Party (handled above) and non-trump numbers
    if (trident >= 0) return trident;

    if (nums.length) return highest(ofLed());
    return 0; // only Fog-like cards (Fog, Lighthouse, Riptide): the first card played takes it
  }

  // Bid 1+: exact = +20 per trick, otherwise -10 per trick off.
  // Bid 0: no tricks = +10 x cards dealt this round, otherwise -10 x cards dealt.
  function scoreFor(bid, won, round) {
    if (bid === 0) return won === 0 ? 10 * round : -10 * round;
    return bid === won ? 20 * won : -10 * Math.abs(bid - won);
  }

  // Capture bonus for real 14s and Cannons in a trick (Ghost copies don't count).
  const cardBonus = (card, trump) => (card.kind === 'num' && card.rank === MAX_RANK ? (card.suit === trump ? TRUMP_14_BONUS : OTHER_14_BONUS)
    : card.kind === 'cannon' ? CANNON_BONUS : 0);
  const trickBonus = (plays, trump) => plays.reduce((a, p) => a + cardBonus(p.card, trump), 0);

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

      case 'setTrump': {
        if (state.phase !== 'lobby' && state.phase !== 'gameOver') return 'Change trump between games.';
        if (!TRUMP_SETTINGS.includes(action.value)) return 'Invalid trump setting.';
        state.trumpSetting = action.value;
        return null;
      }

      case 'setDeck': {
        if (state.phase !== 'lobby' && state.phase !== 'gameOver') return 'Change the deck between games.';
        if (action.reset) { state.deckConfig = defaultDeckConfig(); return null; }
        const v = Number(action.count);
        if (!(action.kind in SPECIAL_INFO) || !Number.isInteger(v) || v < 0 || v > MAX_SPECIAL_COPIES) return 'Invalid deck setting.';
        state.deckConfig[action.kind] = v;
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
        if (card.kind === 'lighthouse' && !SUITS.includes(action.suit)) return 'Pick a trump suit for the Lighthouse.';
        state.hands[pid] = state.hands[pid].filter((c) => c.id !== card.id);
        const play = makePlay(state.trick, pid, card, action.suit);
        state.trick.push(play);
        if (card.kind === 'lighthouse') state.trump = action.suit;
        if (state.trick.length === n) {
          const wi = trickWinnerIndex(state.trick, state.trump);
          state.trickSunk = wi < 0;
          state.trickWinner = wi < 0 ? null : state.trick[wi].pid;
          state.phase = 'trickEnd';
        } else {
          state.turn = step(state, state.turn);
        }
        return null;
      }

      case 'collect': {
        if (state.phase !== 'trickEnd') return 'No trick to collect.';
        const plays = state.trick;
        // each Riptide flips the direction (two in one trick cancel out)
        plays.filter((p) => p.card.kind === 'riptide').forEach(() => { state.dir = -state.dir; });
        const w = state.trickWinner;
        if (w) {
          state.tricksWon[w]++;
          state.bonus[w] += trickBonus(plays, state.trump);
          state.turn = idx(state, w);
        } else {
          // sunk: the player after the Whirlpool leads
          state.turn = step(state, idx(state, plays.find((p) => eff(p).kind === 'whirlpool').pid));
        }
        state.lastTrick = { plays, winner: w, sunk: state.trickSunk };
        state.trick = [];
        state.trickWinner = null;
        state.trickSunk = false;
        if (state.players.every((p) => state.hands[p.id].length === 0)) {
          const rows = {};
          for (const p of state.players) {
            const bid = state.bids[p.id], won = state.tricksWon[p.id];
            const bonus = bid === won ? state.bonus[p.id] : 0;
            const pts = scoreFor(bid, won, state.round) + bonus;
            state.scores[p.id] += pts;
            rows[p.id] = { bid, won, bonus, pts };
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
        fresh.trumpSetting = state.trumpSetting;
        fresh.deckConfig = state.deckConfig;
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
    const wi = state.trick.length ? trickWinnerIndex(state.trick, state.trump) : null;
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
        hasBid: state.bids[p.id] != null, autoBid: state.autoBids.includes(p.id),
        won: state.tricksWon[p.id] ?? 0, bonus: state.bonus[p.id] ?? 0, score: state.scores[p.id] ?? 0,
      })),
      trump: state.trump, baseTrump: state.roundTrump, trumpSetting: state.trumpSetting, dir: state.dir,
      myHand: state.hands[pid] || [],
      legalIds: myTurn && state.phase === 'playing' ? legalCards(state, pid).map((c) => c.id) : [],
      bidSeconds: state.bidSeconds, deckConfig: state.deckConfig, deckSize: deckSize(state.deckConfig),
      bidMsLeft: state.phase === 'bidding' ? Math.max(0, state.bidDeadline - now) : 0,
      trick: state.trick, trickWinner: state.trickWinner, trickSunk: state.trickSunk, lastTrick: state.lastTrick,
      // who would take the trick if it ended right now (null + sinking=true if a Whirlpool would sink it)
      takingId: wi !== null && wi >= 0 ? state.trick[wi].pid : null,
      sinking: wi === -1,
      history: state.history,
    };
  }

  // ---------- Simple bots ----------
  function strength(card, trump) {
    switch (card.kind) {
      case 'fog': case 'lighthouse': case 'riptide': case 'whirlpool': return 0;
      case 'boarding': return 50; // above cannon (45), since it beats cannon and trump
      case 'trident': return 19;
      case 'ghost': return 8;
      case 'calm': return 10;
      case 'mutiny': return 15;
      case 'cannon': return 45;
      default: return card.rank + (card.suit === trump ? 20 : 0);
    }
  }

  function botBid(state, pid) {
    const hand = state.hands[pid];
    let est = 0;
    for (const c of hand) {
      if (c.kind === 'cannon') est += 0.8;
      else if (c.kind === 'boarding') est += 0.85;
      else if (c.kind === 'trident') est += 0.5;
      else if (c.kind === 'mutiny') est += 0.4;
      else if (c.kind === 'ghost') est += 0.3;
      else if (c.kind === 'num' && c.suit === state.trump) est += c.rank >= 10 ? 0.8 : 0.3;
      else if (c.kind === 'num' && c.rank >= 13) est += 0.5;
    }
    const bid = Math.max(0, Math.min(state.round, Math.round(est)));
    return { type: 'bid', value: bid };
  }

  function botPlay(state, pid) {
    const legal = legalCards(state, pid);
    const wantMore = state.tricksWon[pid] < state.bids[pid];
    const wouldWin = (c) => {
      const plays = state.trick.concat([makePlay(state.trick, pid, c, state.trump)]);
      const wi = trickWinnerIndex(plays, state.trump);
      return wi >= 0 && plays[wi].pid === pid;
    };
    const s = (c) => strength(c, state.trump);
    const winners = legal.filter(wouldWin).sort((a, b) => s(a) - s(b));
    const losers = legal.filter((c) => !wouldWin(c)).sort((a, b) => s(a) - s(b));
    const card = wantMore ? winners[0] || losers[0] : losers[losers.length - 1] || winners[0];
    const action = { type: 'play', cardId: card.id };
    if (card.kind === 'lighthouse') {
      // make trump the suit we hold the most of (or our strongest)
      const count = (suit) => state.hands[pid].filter((c) => c.suit === suit).reduce((a, c) => a + 1 + c.rank / 20, 0);
      action.suit = SUITS.slice().sort((a, b) => count(b) - count(a))[0];
    }
    return action;
  }

  function botAction(state, pid) {
    if (state.phase === 'bidding') return botBid(state, pid);
    if (state.phase === 'playing') return botPlay(state, pid);
    return null;
  }

  const BT = {
    SUITS, SUIT_INFO, SPECIAL_INFO, TRUMP_14_BONUS, OTHER_14_BONUS, CANNON_BONUS, BASE_TRUMP, TRUMP_SETTINGS, MAX_RANK, MIN_PLAYERS, MAX_PLAYERS, BID_TIMES, REVEAL_MS, MAX_SPECIAL_COPIES,
    defaultDeckConfig, deckSize, makeDeck, shuffle, maxRoundsFor, newGame, addPlayer, removePlayer, applyAction, missingBids,
    legalCards, makePlay, trickWinnerIndex, scoreFor, waitingOn, viewFor, botAction,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = BT;
  else root.BT = BT;
})(typeof window !== 'undefined' ? window : globalThis);
