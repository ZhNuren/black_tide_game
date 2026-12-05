// Black Tide — UI and peer-to-peer networking.
// The host's browser runs the game (game.js) and sends each player only what they may see.
(function () {
  'use strict';
  const { SUIT_INFO, SPECIAL_INFO } = BT;
  const PREFIX = 'blacktide-v1-';
  const $app = document.getElementById('app');

  // ---------- local identity ----------
  const store = {
    get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  };
  let token = store.get('bt-token');
  if (!token) { token = 'p' + Math.random().toString(36).slice(2, 10); store.set('bt-token', token); }

  const S = {
    role: null,          // 'host' | 'guest'
    roomCode: null,
    peer: null,
    view: null,          // what we render
    status: 'home',      // 'home' | 'connecting' | 'table' | 'error'
    error: '',
    // host only
    game: null, conns: new Map(), timer: null,
    // guest only
    hostConn: null,
  };

  // ---------- helpers ----------
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const roomUrl = (code) => `${location.origin}${location.pathname}?room=${code}`;
  function toast(msg) {
    const t = document.getElementById('toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 2800);
  }
  function makeCode() {
    const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    return Array.from({ length: 5 }, () => A[Math.floor(Math.random() * A.length)]).join('');
  }

  // ---------- host ----------
  function hostCreate(name) {
    S.role = 'host'; S.status = 'connecting'; render();
    S.roomCode = makeCode();
    const peer = new Peer(PREFIX + S.roomCode);
    S.peer = peer;
    peer.on('open', () => {
      S.game = BT.newGame();
      BT.addPlayer(S.game, { id: token, name });
      S.status = 'table';
      history.replaceState(null, '', `?room=${S.roomCode}`);
      hostSync();
    });
    peer.on('connection', (conn) => {
      conn.on('data', (msg) => hostOnMessage(conn, msg));
      conn.on('close', () => hostOnClose(conn));
    });
    peer.on('error', (e) => {
      if (e.type === 'unavailable-id') { peer.destroy(); hostCreate(name); return; }
      if (S.status !== 'table') fail('Could not create a room: ' + (e.message || e.type));
      else toast('Network issue: ' + (e.type || e.message));
    });
    peer.on('disconnected', () => { if (!peer.destroyed) peer.reconnect(); });
  }

  function hostOnMessage(conn, msg) {
    const g = S.game;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'join') {
      const pid = String(msg.token || '').slice(0, 20);
      if (!pid) return;
      const existing = g.players.find((p) => p.id === pid);
      if (existing) {
        existing.connected = true;
        if (msg.name) existing.name = String(msg.name).slice(0, 16);
      } else {
        const err = BT.addPlayer(g, { id: pid, name: msg.name });
        if (err) { conn.send({ type: 'reject', msg: err }); setTimeout(() => conn.close(), 500); return; }
      }
      const old = S.conns.get(pid);
      if (old && old !== conn) old.close();
      conn.pid = pid;
      S.conns.set(pid, conn);
      hostSync();
      return;
    }
    if (msg.type === 'action' && conn.pid) hostAct(conn.pid, msg.action, conn);
  }

  function hostOnClose(conn) {
    if (!conn.pid || S.conns.get(conn.pid) !== conn) return;
    S.conns.delete(conn.pid);
    const g = S.game;
    if (g.phase === 'lobby') BT.removePlayer(g, conn.pid);
    else { const p = g.players.find((x) => x.id === conn.pid); if (p) p.connected = false; }
    hostSync();
  }

  const HOST_ONLY = new Set(['start', 'next', 'addBot', 'kick', 'restart']);
  function hostAct(pid, action, conn) {
    const g = S.game;
    if (!action) return;
    let err = null;
    if (HOST_ONLY.has(action.type) && pid !== token) err = 'Only the host can do that.';
    else if (action.type === 'addBot') {
      const n = g.players.filter((p) => p.bot).length + 1;
      const names = ['Barnacle Bot', 'Rusty Hook', 'Salty Sim', 'Captain Cog', 'Bilge Byte', 'Deckhand 9000', 'Mate-o-matic'];
      err = BT.addPlayer(g, { id: 'bot' + Date.now() + n, name: names[(n - 1) % names.length], bot: true });
    } else if (action.type === 'kick') {
      err = BT.removePlayer(g, action.pid);
      const c = S.conns.get(action.pid); if (c) { c.send({ type: 'reject', msg: 'Removed by host.' }); c.close(); }
    } else if (action.type === 'restart') {
      if (g.phase !== 'gameOver') err = 'Game not over.';
      else err = BT.applyAction(g, pid, { type: 'start' });
    } else {
      err = BT.applyAction(g, pid, action);
    }
    if (err) { if (conn) conn.send({ type: 'error', msg: err }); else toast(err); return; }
    hostSync();
  }

  function hostSync() {
    const g = S.game;
    for (const [pid, conn] of S.conns) if (conn.open) conn.send({ type: 'state', view: BT.viewFor(g, pid), code: S.roomCode });
    S.view = BT.viewFor(g, token);
    render();
    hostSchedule();
  }

  function hostSchedule() {
    clearTimeout(S.timer);
    const g = S.game;
    if (g.phase === 'trickEnd') {
      S.timer = setTimeout(() => { BT.applyAction(g, null, { type: 'collect' }); hostSync(); }, 1900);
      return;
    }
    const pid = BT.waitingOn(g);
    const p = pid && g.players.find((x) => x.id === pid);
    if (p && p.bot) {
      S.timer = setTimeout(() => { BT.applyAction(g, pid, BT.botAction(g, pid)); hostSync(); }, 850);
    }
  }

  // ---------- guest ----------
  function guestJoin(code, name) {
    S.role = 'guest'; S.roomCode = code; S.status = 'connecting'; render();
    const peer = new Peer();
    S.peer = peer;
    let opened = false;
    peer.on('open', () => {
      const conn = peer.connect(PREFIX + code, { reliable: true });
      S.hostConn = conn;
      conn.on('open', () => { opened = true; conn.send({ type: 'join', name, token }); });
      conn.on('data', (msg) => {
        if (msg.type === 'state') { S.view = msg.view; S.status = 'table'; render(); }
        else if (msg.type === 'error') toast(msg.msg);
        else if (msg.type === 'reject') fail(msg.msg);
      });
      conn.on('close', () => { if (S.status === 'table') fail('Lost connection to the host. Reload the page to rejoin.'); });
      setTimeout(() => { if (!opened) fail(`Couldn't reach room ${code}. Check the code, and make sure the host still has the game open.`); }, 12000);
    });
    peer.on('error', (e) => {
      if (e.type === 'peer-unavailable') fail(`Room ${code} doesn't exist (or the host closed it).`);
      else if (S.status !== 'table') fail('Connection problem: ' + (e.message || e.type));
    });
  }

  function act(action) {
    if (S.role === 'host') hostAct(token, action, null);
    else if (S.hostConn && S.hostConn.open) S.hostConn.send({ type: 'action', action });
  }

  function fail(msg) { S.status = 'error'; S.error = msg; render(); }

  // ---------- rendering ----------
  function cardHTML(card, opts = {}) {
    if (!card) return '';
    const cls = ['card'];
    if (opts.small) cls.push('small');
    if (opts.playable) cls.push('playable');
    if (opts.dim) cls.push('dim');
    if (opts.win) cls.push('win');
    const attrs = opts.playable ? ` data-card="${card.id}" role="button" tabindex="0"` : '';
    if (card.kind === 'num') {
      const s = SUIT_INFO[card.suit];
      cls.push('suit-' + card.suit);
      return `<div class="${cls.join(' ')}"${attrs} title="${card.rank} of ${s.name}">
        <span class="corner">${card.rank}</span><span class="pip">${s.icon}</span><span class="corner br">${card.rank}</span></div>`;
    }
    const sp = SPECIAL_INFO[card.kind];
    cls.push('special', 'sp-' + card.kind);
    return `<div class="${cls.join(' ')}"${attrs} title="${sp.name}: ${esc(sp.text)}">
      <span class="pip">${sp.icon}</span><span class="sp-name">${sp.name}</span></div>`;
  }

  function nameOf(v, pid) { const p = v.players.find((x) => x.id === pid); return p ? p.name : '?'; }

  function renderHome() {
    const params = new URLSearchParams(location.search);
    const code = (params.get('room') || '').toUpperCase();
    const name = esc(store.get('bt-name', ''));
    return `<section class="home">
      <div class="hero">
        <div class="hero-cards">${cardHTML({ kind: 'cannon' })}${cardHTML({ kind: 'num', suit: 'coin', rank: 13 })}${cardHTML({ kind: 'mutiny' })}</div>
        <h1>Black Tide</h1>
        <p>Bid exactly how many tricks you'll take. Cannons blast, fog hides, and one Mutiny turns the table upside down.</p>
      </div>
      <form class="panel" id="home-form">
        <label>Your name <input id="name" maxlength="16" required value="${name}" placeholder="e.g. Anne Bonny" autocomplete="nickname"></label>
        ${code ? `
          <p>Joining room <b class="code">${esc(code)}</b></p>
          <button class="primary" data-go="join">Join game</button>
          <button type="button" class="ghost" data-go="newroom">Create my own room instead</button>`
        : `
          <button class="primary" data-go="create">Create a room</button>
          <div class="or">or join with a code</div>
          <div class="row"><input id="code" maxlength="5" placeholder="ABCDE" autocapitalize="characters"><button data-go="join">Join</button></div>`}
      </form>
    </section>`;
  }

  function renderLobby(v) {
    const isHost = S.role === 'host';
    const url = roomUrl(S.roomCode);
    return `<section class="lobby panel">
      <h2>Room <span class="code">${esc(S.roomCode)}</span></h2>
      <p>Send this link to your crew:</p>
      <div class="row"><input readonly value="${esc(url)}" id="share"><button data-act="copy">Copy</button></div>
      <h3>Crew (${v.players.length}/${BT.MAX_PLAYERS})</h3>
      <ul class="crew">${v.players.map((p, i) => `<li>
        <span>${p.bot ? '🤖' : '🧑‍✈️'} ${esc(p.name)}${p.id === v.me ? ' <em>(you)</em>' : ''}${i === 0 ? ' <em>· host</em>' : ''}</span>
        ${isHost && p.id !== v.me ? `<button class="ghost small" data-kick="${p.id}">Remove</button>` : ''}</li>`).join('')}</ul>
      ${isHost ? `<div class="row">
          <button data-act="addBot" ${v.players.length >= BT.MAX_PLAYERS ? 'disabled' : ''}>+ Add bot</button>
          <button class="primary" data-act="start" ${v.players.length < 2 ? 'disabled' : ''}>Set sail (start)</button>
        </div>
        <p class="muted">${v.players.length < 2 ? 'Need at least 2 players. Add a bot to try it solo.' : `${BT.maxRoundsFor(v.players.length)} rounds with this many players.`} Keep this tab open: your browser runs the game.</p>`
      : `<p class="muted">Waiting for the host to start…</p>`}
    </section>`;
  }

  function renderTable(v) {
    const me = v.players.find((p) => p.id === v.me);
    const myTurn = v.turnId === v.me;
    const turnName = v.turnId ? nameOf(v, v.turnId) : '';
    let status = '';
    if (v.phase === 'bidding') status = myTurn ? 'Your bid: how many tricks will you win?' : `${esc(turnName)} is bidding…`;
    else if (v.phase === 'playing') status = myTurn ? 'Your turn: play a card.' : `${esc(turnName)} is playing…`;
    else if (v.phase === 'trickEnd') status = `${esc(nameOf(v, v.trickWinner))} wins the trick!`;
    else if (v.phase === 'roundEnd') status = `Round ${v.round} over.`;
    else if (v.phase === 'gameOver') status = 'Game over!';

    const trumpText = v.trump ? `${SUIT_INFO[v.trump].icon} ${SUIT_INFO[v.trump].name}` : 'No trump';

    const scoreboard = `<div class="scoreboard panel">
      <table><thead><tr><th>Crew</th><th>Bid</th><th>Won</th><th>Score</th></tr></thead><tbody>
      ${v.players.map((p) => `<tr class="${p.id === v.turnId ? 'turn' : ''} ${p.id === v.me ? 'me' : ''}">
        <td>${p.id === v.dealerId ? '<span title="Dealer">🃏</span> ' : ''}${p.bot ? '🤖 ' : ''}${esc(p.name)}${p.connected ? '' : ' <span class="off" title="Disconnected">⚠</span>'}</td>
        <td>${p.bid ?? '–'}</td><td>${p.won}</td><td><b>${p.score}</b></td></tr>`).join('')}
      </tbody></table></div>`;

    const trickPlays = v.phase === 'trickEnd' || v.trick.length ? v.trick : [];
    const trick = `<div class="trick">
      ${trickPlays.length ? trickPlays.map((pl) => `<div class="play">
          ${cardHTML(pl.card, { win: v.phase === 'trickEnd' && pl.pid === v.trickWinner })}
          <div class="who">${esc(nameOf(v, pl.pid))}</div></div>`).join('')
        : `<div class="empty">${v.phase === 'bidding' ? 'Bidding…' : v.phase === 'playing' ? (myTurn ? 'Lead any card' : 'Waiting for the lead…') : ''}</div>`}
    </div>`;

    let action = '';
    if (v.phase === 'bidding' && myTurn) {
      action = `<div class="bids">${Array.from({ length: v.round + 1 }, (_, i) => `<button class="bid" data-bid="${i}" ${i === v.forbiddenBid ? `disabled title="Total bids can't equal ${v.round}"` : ''}>${i}</button>`).join('')}</div>`;
    } else if (v.phase === 'roundEnd' || v.phase === 'gameOver') {
      action = renderRoundSummary(v);
    }

    const hand = `<div class="hand">${v.myHand.map((c) => {
      const playable = v.legalIds.includes(c.id);
      return cardHTML(c, { playable, dim: v.phase === 'playing' && myTurn && !playable });
    }).join('') || '<span class="muted">No cards in hand</span>'}</div>`;

    return `<section class="table">
      <div class="info">
        <div class="pill">Round <b>${v.round}</b> / ${v.maxRounds}</div>
        <div class="pill trumpbox">Trump: <b>${trumpText}</b>${v.trumpCard ? cardHTML(v.trumpCard, { small: true }) : ''}</div>
        ${me && me.bid !== null ? `<div class="pill">You: <b>${me.won}</b> of <b>${me.bid}</b></div>` : ''}
      </div>
      <div class="layout">
        <div class="center">
          <div class="status ${myTurn ? 'mine' : ''}">${status}</div>
          ${trick}
          ${action}
        </div>
        ${scoreboard}
      </div>
      <div class="hand-wrap ${myTurn && v.phase === 'playing' ? 'active' : ''}">${hand}</div>
    </section>`;
  }

  function renderRoundSummary(v) {
    const last = v.history[v.history.length - 1];
    const isHost = S.role === 'host';
    if (v.phase === 'gameOver') {
      const ranked = v.players.slice().sort((a, b) => b.score - a.score);
      return `<div class="summary panel">
        <h2>🏆 ${esc(ranked[0].name)} rules the tide!</h2>
        <ol class="final">${ranked.map((p) => `<li><span>${esc(p.name)}</span><b>${p.score}</b></li>`).join('')}</ol>
        ${renderHistory(v)}
        ${isHost ? '<button class="primary" data-act="restart">Play again</button>' : '<p class="muted">The host can start a new game.</p>'}
      </div>`;
    }
    return `<div class="summary panel">
      <h3>Round ${last.round} results</h3>
      <table><thead><tr><th></th><th>Bid</th><th>Won</th><th>Points</th></tr></thead><tbody>
      ${v.players.map((p) => { const r = last.rows[p.id]; return `<tr><td>${esc(p.name)}</td><td>${r.bid}</td><td>${r.won}</td>
        <td class="${r.pts >= 0 ? 'pos' : 'neg'}">${r.pts > 0 ? '+' : ''}${r.pts}</td></tr>`; }).join('')}
      </tbody></table>
      ${isHost ? '<button class="primary" data-act="next">Deal next round</button>' : '<p class="muted">Waiting for the host to deal…</p>'}
    </div>`;
  }

  function renderHistory(v) {
    return `<details><summary>Round by round</summary><div class="hist"><table><thead><tr><th>Rd</th>
      ${v.players.map((p) => `<th>${esc(p.name)}</th>`).join('')}</tr></thead><tbody>
      ${v.history.map((h) => `<tr><td>${h.round}</td>${v.players.map((p) => { const r = h.rows[p.id];
        return `<td class="${r.pts >= 0 ? 'pos' : 'neg'}">${r.bid}/${r.won} <small>${r.pts > 0 ? '+' : ''}${r.pts}</small></td>`; }).join('')}</tr>`).join('')}
      </tbody></table></div></details>`;
  }

  function render() {
    const badge = document.getElementById('room-badge');
    badge.hidden = !(S.roomCode && S.status === 'table');
    badge.textContent = S.roomCode ? `Room ${S.roomCode}` : '';
    if (S.status === 'home') $app.innerHTML = renderHome();
    else if (S.status === 'connecting') $app.innerHTML = `<div class="panel center-msg"><div class="spinner"></div>Raising the sails… connecting</div>`;
    else if (S.status === 'error') $app.innerHTML = `<div class="panel center-msg"><p>${esc(S.error)}</p><a class="btn primary" href="${location.pathname}">Back to start</a></div>`;
    else if (S.view) $app.innerHTML = S.view.phase === 'lobby' ? renderLobby(S.view) : renderTable(S.view);
  }

  // ---------- events ----------
  $app.addEventListener('click', (e) => {
    const t = e.target.closest('[data-go],[data-act],[data-bid],[data-card],[data-kick]');
    if (!t) return;
    if (t.dataset.go) {
      e.preventDefault();
      if (t.dataset.go === 'newroom') { history.replaceState(null, '', location.pathname); render(); return; }
      const nameEl = document.getElementById('name');
      const name = nameEl.value.trim();
      if (!name) { nameEl.focus(); toast('Enter your name first'); return; }
      store.set('bt-name', name);
      if (t.dataset.go === 'create') hostCreate(name);
      else {
        const code = ((document.getElementById('code') || {}).value || new URLSearchParams(location.search).get('room') || '').trim().toUpperCase();
        if (!/^[A-Z]{5}$/.test(code)) { toast('Room codes are 5 letters'); return; }
        guestJoin(code, name);
      }
    } else if (t.dataset.act === 'copy') {
      const inp = document.getElementById('share');
      (navigator.clipboard ? navigator.clipboard.writeText(inp.value) : Promise.reject()).then(() => toast('Link copied!'), () => { inp.select(); document.execCommand('copy'); toast('Link copied!'); });
    } else if (t.dataset.act) act({ type: t.dataset.act });
    else if (t.dataset.bid) act({ type: 'bid', value: Number(t.dataset.bid) });
    else if (t.dataset.card) act({ type: 'play', cardId: t.dataset.card });
    else if (t.dataset.kick) act({ type: 'kick', pid: t.dataset.kick });
  });
  $app.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.dataset && e.target.dataset.card) { e.preventDefault(); e.target.click(); }
  });
  $app.addEventListener('submit', (e) => e.preventDefault());

  document.getElementById('rules-btn').addEventListener('click', () => document.getElementById('rules').showModal());
  window.addEventListener('beforeunload', (e) => {
    if (S.role === 'host' && S.game && S.game.phase !== 'lobby' && S.game.phase !== 'gameOver') { e.preventDefault(); e.returnValue = ''; }
  });

  if (typeof Peer === 'undefined') fail('Could not load the networking library. Check your internet connection and reload.');
  else render();
})();
