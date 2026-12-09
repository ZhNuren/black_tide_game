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
    del: (k) => { try { localStorage.removeItem(k); } catch {} },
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
    game: null, conns: new Map(), timers: [],
    deadline: 0,         // local time when bidding closes
    // guest only
    hostConn: null,
    // chat
    chat: [], chatOpen: false, unread: 0,
    // voice
    voice: [],           // roster from the host: [{pid, name, peerId, muted}]
    hostVoice: new Map(),// host only: pid -> {peerId, muted}
    mic: null,           // our MediaStream while voice is on
    muted: false,
    calls: new Map(),    // peerId -> {call, audio}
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
  // The host's browser saves the game after every change, so a reload (or a dropped connection)
  // reopens the same room and carries on where it stopped.
  const SAVE_KEY = 'bt-host';
  const SAVE_HOURS = 12;
  function hostSave() {
    if (S.role !== 'host' || !S.game || S.closing) return;
    store.set(SAVE_KEY, JSON.stringify({ code: S.roomCode, game: S.game, chat: S.chat, ts: Date.now() }));
  }
  function loadSave() {
    try {
      const d = JSON.parse(store.get(SAVE_KEY, 'null'));
      if (d && /^[A-Z]{5}$/.test(d.code) && d.game && Date.now() - d.ts < SAVE_HOURS * 3600e3) return d;
    } catch {}
    return null;
  }

  function hostCreate(name, saved) {
    S.role = 'host'; S.status = 'connecting';
    S.roomCode = saved ? saved.code : makeCode();
    S.connectMsg = saved ? `Reopening room ${S.roomCode}…` : '';
    render();
    let tries = 0;
    const open = () => {
      const peer = new Peer(PREFIX + S.roomCode);
      S.peer = peer;
      peer.on('open', () => {
        if (saved) restoreGame(saved);
        else { S.game = BT.newGame(); BT.addPlayer(S.game, { id: token, name }); }
        S.status = 'table';
        history.replaceState(null, '', `?room=${S.roomCode}`);
        hostSync();
      });
      peer.on('call', onCall);
      peer.on('connection', (conn) => {
        conn.on('data', (msg) => hostOnMessage(conn, msg));
        conn.on('close', () => hostOnClose(conn));
      });
      peer.on('error', (e) => {
        if (e.type === 'unavailable-id') {
          peer.destroy();
          if (!saved) { S.roomCode = makeCode(); open(); return; }
          // the server can take a few seconds to release the code of the page we just reloaded
          // (up to a couple of minutes if the old page lost its connection instead of closing)
          if (++tries <= 60) { setTimeout(open, 2000); return; }
          fail(`Couldn't reopen room ${S.roomCode}. Is it still open in another tab or window?`);
          return;
        }
        if (S.status !== 'table') fail('Could not create a room: ' + (e.message || e.type));
        else toast('Network issue: ' + (e.type || e.message));
      });
      peer.on('disconnected', () => { if (!peer.destroyed) peer.reconnect(); });
    };
    open();
  }

  function restoreGame(saved) {
    const g = saved.game;
    S.game = g;
    S.chat = Array.isArray(saved.chat) ? saved.chat : [];
    // everyone has to reconnect; their seats, cards and scores are kept
    for (const p of g.players) p.connected = p.bot || p.id === token;
    // give people time to come back before bids are picked for them
    if (g.phase === 'bidding') g.bidDeadline = Math.max(g.bidDeadline, Date.now() + 20000);
    if (g.phase === 'lobby') {
      setTimeout(() => {
        if (S.game !== g || g.phase !== 'lobby') return;
        const before = g.players.length;
        g.players = g.players.filter((p) => p.connected);
        if (g.players.length !== before) hostSync();
      }, 60000);
    }
    toast('Game restored. Waiting for your crew to reconnect…');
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
      conn.send({ type: 'chatHistory', msgs: S.chat });
      hostSync();
      hostVoiceBroadcast();
      return;
    }
    if (msg.type === 'action' && conn.pid) hostAct(conn.pid, msg.action, conn);
    if (msg.type === 'chat' && conn.pid) hostChat(conn.pid, msg.text);
    if (msg.type === 'voice' && conn.pid) hostVoiceSet(conn.pid, conn.peer, msg.on, msg.muted);
  }

  function hostOnClose(conn) {
    if (!conn.pid || S.conns.get(conn.pid) !== conn) return;
    S.conns.delete(conn.pid);
    if (S.hostVoice.delete(conn.pid)) hostVoiceBroadcast();
    const g = S.game;
    if (g.phase === 'lobby') BT.removePlayer(g, conn.pid);
    else { const p = g.players.find((x) => x.id === conn.pid); if (p) p.connected = false; }
    hostSync();
  }

  const HOST_ONLY = new Set(['start', 'next', 'addBot', 'kick', 'restart', 'setTimer', 'abort', 'setDeck', 'setTrump']);
  const INTERNAL = new Set(['collect', 'bidTimeout', 'startPlay']);
  function hostAct(pid, action, conn) {
    const g = S.game;
    if (!action) return;
    let err = null;
    if (INTERNAL.has(action.type)) err = 'Not allowed.';
    else if (HOST_ONLY.has(action.type) && pid !== token) err = 'Only the host can do that.';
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

  // ---------- chat (the host relays every message to everyone) ----------
  const CHAT_MAX = 200, CHAT_KEEP = 100;
  function hostChat(pid, text) {
    text = String(text || '').trim().slice(0, CHAT_MAX);
    const p = S.game && S.game.players.find((x) => x.id === pid);
    if (!text || !p) return;
    const m = { from: pid, name: p.name, text, ts: Date.now() };
    S.chat.push(m);
    if (S.chat.length > CHAT_KEEP) S.chat.splice(0, S.chat.length - CHAT_KEEP);
    for (const c of S.conns.values()) if (c.open) c.send({ type: 'chat', msg: m });
    hostSave();
    gotChat(m);
  }
  function sendChat(text) {
    if (S.role === 'host') hostChat(token, text);
    else if (S.hostConn && S.hostConn.open) {
      S.hostConn.send({ type: 'chat', text });
      // the host echoes every message back; if it doesn't, the host is running an old version of the page
      clearTimeout(sendChat._t);
      sendChat._t = setTimeout(() => toast('Message not delivered: the host should reload the page.'), 4000);
    }
  }
  function gotChat(m) {
    if (m.from === token) clearTimeout(sendChat._t);
    if (!S.chatOpen && m.from !== token) {
      S.unread++;
      toast(`💬 ${m.name}: ${m.text.length > 60 ? m.text.slice(0, 60) + '…' : m.text}`);
    }
    renderChat();
  }
  const $chat = document.getElementById('chat');
  const $chatLog = document.getElementById('chat-log');
  const $chatBtn = document.getElementById('chat-btn');
  const $unread = document.getElementById('chat-unread');
  function renderChat() {
    const inRoom = S.status === 'table';
    $chatBtn.hidden = !inRoom;
    if (!inRoom) S.chatOpen = false;
    $chat.hidden = !S.chatOpen;
    $unread.hidden = !S.unread;
    $unread.textContent = S.unread > 9 ? '9+' : S.unread;
    if (!S.chatOpen) return;
    const atBottom = $chatLog.scrollHeight - $chatLog.scrollTop - $chatLog.clientHeight < 40;
    $chatLog.innerHTML = S.chat.length
      ? S.chat.map((m) => `<div class="msg${m.from === token ? ' me' : ''}"><b>${esc(m.name)}</b><time>${new Date(m.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time><br>${esc(m.text)}</div>`).join('')
      : '<div class="empty">No messages yet. Say ahoy!</div>';
    if (atBottom || $chatLog.dataset.n !== String(S.chat.length)) $chatLog.scrollTop = $chatLog.scrollHeight;
    $chatLog.dataset.n = S.chat.length;
  }
  function setChatOpen(open) {
    S.chatOpen = open;
    if (open) S.unread = 0;
    renderChat();
    if (open) document.getElementById('chat-input').focus();
  }
  $chatBtn.addEventListener('click', () => setChatOpen(!S.chatOpen));
  document.getElementById('chat-close').addEventListener('click', () => setChatOpen(false));
  document.getElementById('chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const inp = document.getElementById('chat-input');
    const text = inp.value.trim();
    if (!text) return;
    sendChat(text);
    inp.value = '';
    $emojiPick.hidden = true; $emojiBtn.setAttribute('aria-expanded', 'false');
  });
  // emoji picker (desktop keyboards have no emoji key)
  const EMOJIS = ('😀 😂 🤣 😅 😊 😉 😎 🤔 😏 😬 😱 😭 😡 🥳 😴 🤯 🙄 😇 🤫 🤝 👍 👎 👏 🙌 🙏 💪 👀 🫡 ' +
    '❤️ 🔥 💯 ✨ 🎉 🏆 💀 ☠️ 🏴‍☠️ ⚓ 🪙 💎 🦜 🌊 🐙 🦈 🍀 🎲 🃏 🍺 🍻 🤞 😤 🫠 ✅ ❌').split(' ');
  const $emojiPick = document.getElementById('emoji-pick');
  const $emojiBtn = document.getElementById('emoji-btn');
  $emojiPick.innerHTML = EMOJIS.map((e) => `<button type="button" data-emoji="${e}" aria-label="${e}">${e}</button>`).join('');
  $emojiBtn.addEventListener('click', () => {
    $emojiPick.hidden = !$emojiPick.hidden;
    $emojiBtn.setAttribute('aria-expanded', String(!$emojiPick.hidden));
  });
  $emojiPick.addEventListener('click', (e) => {
    const b = e.target.closest('[data-emoji]');
    if (!b) return;
    const inp = document.getElementById('chat-input');
    const at = inp.selectionStart ?? inp.value.length, end = inp.selectionEnd ?? at;
    const next = inp.value.slice(0, at) + b.dataset.emoji + inp.value.slice(end);
    if (next.length > inp.maxLength) return;
    inp.value = next;
    const pos = at + b.dataset.emoji.length;
    inp.focus(); inp.setSelectionRange(pos, pos);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.chatOpen && !document.getElementById('rules').open) setChatOpen(false); });

  // ---------- voice (everyone with voice on calls each other directly; the host keeps the list) ----------
  function hostVoiceSet(pid, peerId, on, muted) {
    if (on) S.hostVoice.set(pid, { peerId: String(peerId), muted: !!muted });
    else S.hostVoice.delete(pid);
    hostVoiceBroadcast();
  }
  function hostVoiceBroadcast() {
    const g = S.game;
    if (!g) return;
    const list = [...S.hostVoice].map(([pid, v]) => {
      const p = g.players.find((x) => x.id === pid);
      return { pid, name: p ? p.name : '?', peerId: v.peerId, muted: v.muted };
    });
    for (const c of S.conns.values()) if (c.open) c.send({ type: 'voiceRoster', list });
    gotRoster(list);
  }
  function tellVoice() {
    const on = !!S.mic;
    if (S.role === 'host') hostVoiceSet(token, S.peer.id, on, S.muted);
    else if (S.hostConn && S.hostConn.open) S.hostConn.send({ type: 'voice', on, muted: S.muted });
  }
  async function voiceOn() {
    if (S.mic) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { toast('Voice needs a secure (https) page and a browser with microphone support.'); return; }
    try {
      S.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    } catch (e) {
      toast(e && e.name === 'NotAllowedError' ? 'Microphone permission was blocked. Allow it in the browser’s address bar.' : 'Could not open the microphone.');
      return;
    }
    if (S.status !== 'table') { voiceOff(); return; }
    S.muted = false;
    tellVoice();
    connectVoice();
    renderVoice();
  }
  function voiceOff() {
    if (S.mic) S.mic.getTracks().forEach((t) => t.stop());
    S.mic = null;
    for (const peerId of [...S.calls.keys()]) dropCall(peerId);
    if (S.status === 'table') tellVoice();
    renderVoice();
  }
  function setMuted(m) {
    S.muted = m;
    if (S.mic) S.mic.getAudioTracks().forEach((t) => { t.enabled = !m; });
    tellVoice();
    renderVoice();
  }
  function gotRoster(list) {
    S.voice = Array.isArray(list) ? list : [];
    connectVoice();
    renderVoice();
  }
  // call everyone in the roster we're not talking to yet; only the lower peer id dials, so each pair has one call
  function connectVoice() {
    const others = new Set(S.voice.filter((v) => v.pid !== token).map((v) => v.peerId));
    for (const peerId of [...S.calls.keys()]) if (!others.has(peerId)) dropCall(peerId);
    if (!S.mic || !S.peer) return;
    for (const peerId of others) {
      if (S.calls.has(peerId) || !(S.peer.id < peerId)) continue;
      wireCall(S.peer.call(peerId, S.mic));
    }
  }
  function onCall(call) {
    if (!S.mic) { call.close(); return; }
    if (S.calls.has(call.peer)) dropCall(call.peer);
    call.answer(S.mic);
    wireCall(call);
  }
  function wireCall(call) {
    if (!call) return;
    const entry = { call, audio: null };
    S.calls.set(call.peer, entry);
    call.on('stream', (remote) => {
      if (S.calls.get(call.peer) !== entry) return;
      if (!entry.audio) { entry.audio = new Audio(); entry.audio.autoplay = true; document.body.appendChild(entry.audio); }
      entry.audio.srcObject = remote;
      entry.audio.play().catch(() => toast('Tap anywhere to hear voice chat.'));
      renderVoice();
    });
    const gone = () => { if (S.calls.get(call.peer) === entry) { dropCall(call.peer); renderVoice(); } };
    call.on('close', gone);
    call.on('error', gone);
  }
  function dropCall(peerId) {
    const e = S.calls.get(peerId);
    if (!e) return;
    S.calls.delete(peerId);
    try { e.call.close(); } catch {}
    if (e.audio) { e.audio.srcObject = null; e.audio.remove(); }
  }
  // browsers may block audio until the page is touched
  document.addEventListener('pointerdown', () => { for (const e of S.calls.values()) if (e.audio && e.audio.paused) e.audio.play().catch(() => {}); });

  const $voiceBtn = document.getElementById('voice-btn');
  const $muteBtn = document.getElementById('mute-btn');
  const $voiceBar = document.getElementById('voice-bar');
  function renderVoice() {
    const inRoom = S.status === 'table';
    $voiceBtn.hidden = !inRoom;
    const on = !!S.mic;
    $voiceBtn.classList.toggle('on', on);
    $voiceBtn.textContent = on ? '📞 Leave voice' : `🎙 Voice${S.voice.length ? ` (${S.voice.length})` : ''}`;
    $muteBtn.hidden = !inRoom || !on;
    $muteBtn.textContent = S.muted ? '🔇 Unmute' : '🔊 Mute';
    $muteBtn.classList.toggle('muted', S.muted);
    $voiceBar.hidden = !inRoom || !S.voice.length;
    $voiceBar.innerHTML = '🎙 In voice: ' + S.voice.map((v) => {
      const me = v.pid === token;
      const linked = me || (S.calls.get(v.peerId) || {}).audio;
      const state = v.muted ? ' 🔇' : (on && !linked ? ' <span class="muted">(connecting…)</span>' : '');
      return `<span class="vc${me ? ' me' : ''}">${esc(v.name)}${me ? ' (you)' : ''}${state}</span>`;
    }).join(', ') + (on ? '' : ' <span class="muted">· press 🎙 Voice to join</span>');
  }
  $voiceBtn.addEventListener('click', () => (S.mic ? voiceOff() : voiceOn()));
  $muteBtn.addEventListener('click', () => setMuted(!S.muted));

  function hostSync() {
    const g = S.game;
    for (const [pid, conn] of S.conns) if (conn.open) conn.send({ type: 'state', view: BT.viewFor(g, pid), code: S.roomCode });
    setView(BT.viewFor(g, token));
    hostSchedule();
    hostSave();
  }

  function hostSchedule() {
    S.timers.forEach(clearTimeout);
    S.timers = [];
    const g = S.game;
    const later = (ms, fn) => S.timers.push(setTimeout(() => { fn(); hostSync(); }, ms));
    if (g.phase === 'bidding') {
      // bots think for a moment, then everyone left over gets an automatic bid when time is up
      g.players.filter((p) => p.bot && g.bids[p.id] === null).forEach((p, i) =>
        later(1200 + i * 500 + Math.random() * 1500, () => BT.applyAction(g, p.id, BT.botAction(g, p.id))));
      later(Math.max(0, g.bidDeadline - Date.now()), () => BT.applyAction(g, null, { type: 'bidTimeout' }));
    } else if (g.phase === 'reveal') {
      later(BT.REVEAL_MS, () => BT.applyAction(g, null, { type: 'startPlay' }));
    } else if (g.phase === 'trickEnd') {
      later(1900, () => BT.applyAction(g, null, { type: 'collect' }));
    } else {
      const pid = BT.waitingOn(g);
      const p = pid && g.players.find((x) => x.id === pid);
      if (p && p.bot) later(850, () => BT.applyAction(g, pid, BT.botAction(g, pid)));
    }
  }

  // ---------- guest ----------
  function guestJoin(code, name) {
    S.role = 'guest'; S.roomCode = code; S.status = 'connecting'; S.guestName = name; S.connectMsg = '';
    render();
    store.set('bt-joined', code);
    const peer = new Peer();
    S.peer = peer;
    peer.on('call', onCall);
    S.joinTries = 0;
    peer.on('open', () => { if (!S.hostConn) guestConnect(true); });
    peer.on('error', (e) => {
      if (S.reconnecting) return; // the retry loop deals with it
      if (e.type === 'peer-unavailable') fail(`Room ${code} doesn't exist (or the host closed it).`);
      else if (S.status !== 'table') fail('Connection problem: ' + (e.message || e.type));
    });
    peer.on('disconnected', () => { if (!peer.destroyed) peer.reconnect(); });
  }

  function guestConnect(first) {
    const conn = S.peer.connect(PREFIX + S.roomCode, { reliable: true });
    S.hostConn = conn;
    let opened = false;
    conn.on('open', () => {
      opened = true;
      const was = S.reconnecting;
      S.reconnecting = 0;
      conn.send({ type: 'join', name: S.guestName, token });
      if (S.mic) tellVoice();
      if (was) { toast('Reconnected!'); render(); }
    });
    conn.on('data', (msg) => {
      if (msg.type === 'state') {
        if (S.view && S.view.phase !== 'lobby' && msg.view.phase === 'lobby') toast('The host ended the game.');
        S.status = 'table'; setView(msg.view);
      }
      else if (msg.type === 'chat') { S.chat.push(msg.msg); if (S.chat.length > CHAT_KEEP) S.chat.shift(); gotChat(msg.msg); }
      else if (msg.type === 'voiceRoster') gotRoster(msg.list);
      else if (msg.type === 'chatHistory') { S.chat = Array.isArray(msg.msgs) ? msg.msgs : []; renderChat(); }
      else if (msg.type === 'error') toast(msg.msg);
      else if (msg.type === 'reject') { store.del('bt-joined'); fail(msg.msg); }
    });
    conn.on('close', () => { if (S.hostConn === conn && S.status === 'table') startReconnect(); });
    setTimeout(() => {
      if (opened || S.hostConn !== conn) return;
      if (first) {
        // a direct connection sometimes needs a second or third try; then it's almost always the network
        try { conn.close(); } catch {}
        if (++S.joinTries < 3) {
          S.connectMsg = `Still trying to reach room ${S.roomCode}… (attempt ${S.joinTries + 1} of 3)`;
          render();
          guestConnect(true);
          return;
        }
        fail(`Couldn't connect to room ${S.roomCode}. The room exists, but your network and the host's network can't link up directly. ` +
          'This happens on some mobile data, school/work Wi-Fi and routers. Try switching between Wi-Fi and mobile data (you or the host), then reload.');
        return;
      }
      try { conn.close(); } catch {}
      guestRetry();
    }, first ? 12000 : 4000);
  }

  // The host dropped (reloaded, lost signal…): keep the table on screen and keep trying for a while.
  const RECONNECT_MS = 3 * 60 * 1000;
  function startReconnect() {
    if (S.reconnecting) return;
    S.reconnecting = Date.now();
    render();
    setTimeout(guestRetry, 1500);
  }
  function guestRetry() {
    if (!S.reconnecting || S.status !== 'table') return;
    if (Date.now() - S.reconnecting > RECONNECT_MS) {
      S.reconnecting = 0;
      fail('The host has been gone for 3 minutes. Reload the page to try again.');
      return;
    }
    if (S.peer.disconnected && !S.peer.destroyed) S.peer.reconnect();
    guestConnect(false);
  }

  function hostCloseRoom() {
    S.timers.forEach(clearTimeout);
    S.closing = true;
    store.del(SAVE_KEY);
    for (const c of S.conns.values()) { try { c.send({ type: 'reject', msg: 'The host closed the room.' }); } catch {} }
    setTimeout(() => {
      if (S.peer) S.peer.destroy();
      voiceOff();
      Object.assign(S, { closing: false, hostVoice: new Map(), voice: [], role: null, roomCode: null, peer: null, view: null, game: null, conns: new Map(), status: 'home', chat: [], unread: 0 });
      history.replaceState(null, '', location.pathname);
      render();
    }, 300);
  }

  function act(action) {
    if (S.role === 'host') hostAct(token, action, null);
    else if (S.hostConn && S.hostConn.open) S.hostConn.send({ type: 'action', action });
    else toast('Reconnecting to the host… try again in a moment.');
  }

  function setView(v) {
    const wasBidding = S.view && S.view.phase === 'bidding' && S.view.round === v.round;
    // keep the countdown steady instead of jumping on every update
    if (v.phase === 'bidding' && !(wasBidding && Math.abs(S.deadline - (Date.now() + v.bidMsLeft)) < 1500)) S.deadline = Date.now() + v.bidMsLeft;
    S.view = v;
    render();
  }

  function tickCountdown() {
    const el = document.getElementById('countdown');
    if (!el || !S.view || S.view.phase !== 'bidding') return;
    const left = Math.max(0, S.deadline - Date.now());
    const secs = Math.ceil(left / 1000);
    el.querySelector('.secs').textContent = secs + 's';
    el.querySelector('.bar i').style.width = (100 * left / (S.view.bidSeconds * 1000)) + '%';
    el.classList.toggle('urgent', secs <= 5);
  }
  setInterval(tickCountdown, 200);

  function fail(msg) { voiceOff(); S.status = 'error'; S.error = msg; render(); }

  // ---------- rendering ----------
  function cardHTML(card, opts = {}) {
    if (!card) return '';
    const cls = ['card'];
    if (opts.small) cls.push('small');
    if (opts.playable) cls.push('playable');
    if (opts.dim) cls.push('dim');
    if (opts.win) cls.push('win');
    if (opts.lead) cls.push('leading');
    const attrs = opts.playable ? ` data-card="${card.id}" role="button" tabindex="0"` : '';
    if (card.kind === 'num') {
      const s = SUIT_INFO[card.suit];
      cls.push('suit-' + card.suit);
      return `<div class="${cls.join(' ')}"${attrs} title="${card.rank} of ${s.name}">
        <span class="corner">${card.rank}</span><span class="pip">${s.icon}</span><span class="corner br">${card.rank}</span></div>`;
    }
    const sp = SPECIAL_INFO[card.kind];
    cls.push('special', 'sp-' + card.kind);
    // in a trick: show what a Ghost Ship copied, and which trump a Lighthouse picked
    const pl = opts.play;
    let badge = '';
    if (pl && pl.as) badge = `<span class="badge" title="Copying">= ${pl.as.kind === 'num' ? pl.as.rank + SUIT_INFO[pl.as.suit].icon : SPECIAL_INFO[pl.as.kind].icon}</span>`;
    if (pl && pl.suit) badge = `<span class="badge" title="New trump">→ ${SUIT_INFO[pl.suit].icon}</span>`;
    return `<div class="${cls.join(' ')}"${attrs} title="${sp.name}: ${esc(sp.text)}">
      <span class="pip">${sp.icon}</span><span class="sp-name">${sp.name}</span>${badge}</div>`;
  }

  function nameOf(v, pid) { const p = v.players.find((x) => x.id === pid); return p ? p.name : '?'; }

  const resumable = () => { const d = loadSave(); return !!(d && d.game.phase !== 'gameOver'); };
  function renderHome() {
    const params = new URLSearchParams(location.search);
    const code = (params.get('room') || '').toUpperCase();
    const name = esc(store.get('bt-name', ''));
    return `<section class="home">
      <div class="hero">
        <div class="hero-cards">${cardHTML({ kind: 'cannon' })}${cardHTML({ kind: 'num', suit: 'anchor', rank: 14 })}${cardHTML({ kind: 'mutiny' })}</div>
        <h1>Black Tide</h1>
        <p>Bid exactly how many tricks you'll take. Trump rules the sea, Cannons blast, Ghost Ships copy, and a Whirlpool can swallow everything.</p>
      </div>
      <form class="panel" id="home-form">
        <label>Your name <input id="name" maxlength="16" required value="${name}" placeholder="e.g. Anne Bonny" autocomplete="nickname"></label>
        ${resumable() ? `
          <button class="primary" data-go="resume">Reopen my room <b class="code">${esc(loadSave().code)}</b></button>
          <p class="muted">Your game there is saved: round ${loadSave().game.round || '-'}, ${loadSave().game.players.length} players.</p>
          <div class="or">or</div>` : ''}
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
      ${isHost ? `<label class="row timer-pick">Bidding timer
          <select id="bid-timer">${BT.BID_TIMES.map((t) => `<option value="${t}" ${t === v.bidSeconds ? 'selected' : ''}>${t} seconds</option>`).join('')}</select></label>
        <label class="row timer-pick">Trump suit
          <select id="trump-pick">${BT.TRUMP_SETTINGS.map((t) => `<option value="${t}" ${t === v.trumpSetting ? 'selected' : ''}>${trumpSettingText(t)}</option>`).join('')}</select></label>
        <div class="row">
          <button data-act="addBot" ${v.players.length >= BT.MAX_PLAYERS ? 'disabled' : ''}>+ Add bot</button>
          <button class="primary" data-act="start" ${v.players.length < 2 ? 'disabled' : ''}>Set sail (start)</button>
        </div>
        <p class="muted">${v.players.length < 2 ? 'Need at least 2 players. Add a bot to try it solo.' : `${BT.maxRoundsFor(v.players.length, v.deckConfig)} rounds with this many players.`} Keep this tab open: your browser runs the game.</p>
        ${renderDeck(v, true)}
        <button class="ghost small close-room" data-act="closeRoom">Close room &amp; back to menu</button>`
      : `<p class="muted">Bidding timer: ${v.bidSeconds}s · Trump: ${trumpSettingText(v.trumpSetting)}. Waiting for the host to start…</p>${renderDeck(v, false)}`}
    </section>`;
  }

  function trumpSettingText(t) {
    return t === 'random' ? '🎲 Random each round' : `${SUIT_INFO[t].icon} ${SUIT_INFO[t].name} (${SUIT_INFO[t].color})`;
  }

  function renderDeck(v, editable) {
    const rows = Object.entries(SPECIAL_INFO).map(([k, sp]) => {
      const n = v.deckConfig[k];
      return `<li class="${n ? '' : 'off-card'}">
        <span class="dk-icon">${sp.icon}</span>
        <span class="dk-text"><b>${sp.name}</b><small>${esc(sp.text)}</small></span>
        ${editable ? `<span class="stepper">
            <button class="small" data-deck="${k}" data-n="${n - 1}" ${n <= 0 ? 'disabled' : ''} aria-label="Fewer ${sp.name}">−</button>
            <b>${n || 'off'}</b>
            <button class="small" data-deck="${k}" data-n="${n + 1}" ${n >= BT.MAX_SPECIAL_COPIES ? 'disabled' : ''} aria-label="More ${sp.name}">+</button></span>`
        : `<b class="dk-count">${n ? '×' + n : 'off'}</b>`}</li>`;
    }).join('');
    return `<details class="deck" ${editable ? 'open' : ''}><summary>Deck: <b>${v.deckSize}</b> cards
        <span class="muted">(56 numbered 1–14 in ⚓ black · 🪙 yellow · 💎 blue · 🦜 green, plus specials)</span></summary>
      <ul>${rows}</ul>
      ${editable ? '<button class="ghost small" data-deck-reset>Reset to default</button>' : ''}</details>`;
  }

  function renderTable(v) {
    const me = v.players.find((p) => p.id === v.me);
    const myTurn = v.turnId === v.me;
    const turnName = v.turnId ? nameOf(v, v.turnId) : '';
    let status = '';
    const waitingBids = v.players.filter((p) => !p.hasBid).length;
    if (v.phase === 'bidding') status = me && !me.hasBid ? 'Look at your cards: how many tricks will you win?' : `You bid <b>${me ? me.bid : ''}</b>. Waiting for ${waitingBids} more…`;
    const leaderName = v.leaderId === v.me ? 'You' : esc(nameOf(v, v.leaderId));
    if (v.phase === 'reveal') status = `Bids revealed! <b>${leaderName}</b> ${v.leaderId === v.me ? 'lead' : 'leads'} the first trick.`;
    else if (v.phase === 'playing') status = myTurn
      ? (v.trick.length ? '⭐ Your turn: play a card.' : '⭐ Your turn: lead the trick with any card.')
      : (v.trick.length ? `Waiting for <b>${esc(turnName)}</b> to play…` : `<b>${esc(turnName)}</b> leads this trick…`);
    if (v.phase === 'playing' && v.takingId) status += `<div class="taking-line">Currently taking the trick: <b>${v.takingId === v.me ? 'You' : esc(nameOf(v, v.takingId))}</b></div>`;
    else if (v.phase === 'playing' && v.sinking) status += `<div class="taking-line">🌀 The Whirlpool is sinking this trick: nobody gets it</div>`;
    else if (v.phase === 'trickEnd') status = v.trickSunk ? '🌀 The trick sinks! Nobody gets it.' : `<b>${v.trickWinner === v.me ? 'You' : esc(nameOf(v, v.trickWinner))}</b> ${v.trickWinner === v.me ? 'win' : 'wins'} the trick!`;
    else if (v.phase === 'roundEnd') status = `Round ${v.round} over.`;
    else if (v.phase === 'gameOver') status = 'Game over!';

    const trumpText = `${SUIT_INFO[v.trump].icon} ${SUIT_INFO[v.trump].name}`;

    const scoreboard = `<div class="scoreboard panel">
      <table><thead><tr><th>Crew</th><th>Bid</th><th>Won</th><th>Score</th></tr></thead><tbody>
      ${v.players.map((p) => `<tr class="${p.id === v.turnId ? 'turn' : ''} ${p.id === v.me ? 'me' : ''}">
        <td>${p.id === v.turnId ? '<span class="arrow">▶</span>' : ''}${p.bot ? '🤖 ' : ''}${esc(p.name)}${p.connected ? '' : ' <span class="off" title="Disconnected">⚠</span>'}
          ${(v.phase === 'bidding' || v.phase === 'reveal') && p.id === v.leaderId ? '<span class="tag lead">leads first</span>' : ''}
          ${v.phase === 'playing' && p.id === v.leaderId && v.trick.length ? '<span class="tag">led</span>' : ''}</td>
        <td>${v.phase === 'bidding' ? (p.id === v.me && p.hasBid ? p.bid : p.hasBid ? '<span class="ok" title="Bid placed">✓</span>' : '<span class="muted">…</span>') : (p.bid ?? '–')}${p.autoBid ? ' <span class="muted" title="Picked automatically when time ran out">⏱</span>' : ''}</td><td>${p.won}</td><td><b>${p.score}</b></td></tr>`).join('')}
      </tbody></table></div>`;

    const trickPlays = v.phase === 'trickEnd' || v.trick.length ? v.trick : [];
    const trick = `<div class="trick ${(v.phase === 'trickEnd' && v.trickSunk) || (v.phase === 'playing' && v.sinking) ? 'sunk' : ''}">
      ${trickPlays.length ? trickPlays.map((pl) => {
          const done = v.phase === 'trickEnd';
          const taking = pl.pid === (done ? v.trickWinner : v.takingId);
          return `<div class="play ${taking ? 'taking' : ''}">
          ${taking ? `<div class="take-tag">${done ? '🏆 wins' : '🏴‍☠️ taking'}</div>` : '<div class="take-tag empty-tag"></div>'}
          ${cardHTML(pl.card, { win: done && taking, lead: !done && taking, play: pl })}
          <div class="who">${esc(nameOf(v, pl.pid))}</div></div>`; }).join('')
        : `<div class="empty">${v.phase === 'playing' ? (myTurn ? '⭐ You lead: play any card' : `<b>${esc(turnName)}</b> leads this trick`) : ''}</div>`}
    </div>`;
    const reveal = `<div class="reveal">${v.players.map((p, i) => `<div class="reveal-bid" style="animation-delay:${i * 120}ms">
        <div class="num">${p.bid}</div><div class="who">${esc(p.name)}${p.autoBid ? ' ⏱' : ''}</div></div>`).join('')}</div>`;

    let action = '';
    const lh = S.lighthouse && v.phase === 'playing' && myTurn && v.legalIds.includes(S.lighthouse) ? S.lighthouse : null;
    if (lh) {
      action = `<div class="picker panel"><b>🗼 Lighthouse: pick the trump suit for the rest of the round</b>
        <div class="row">${BT.SUITS.map((s) => `<button class="suit-btn suit-${s}" data-lh-suit="${s}">${SUIT_INFO[s].icon} ${SUIT_INFO[s].name}</button>`).join('')}</div>
        <button class="ghost small" data-lh-cancel>Cancel</button></div>`;
    } else if (v.phase === 'bidding') {
      action = `<div id="countdown" class="countdown"><div class="bar"><i></i></div><span class="secs"></span></div>
        ${me && !me.hasBid ? `<div class="bids">${Array.from({ length: v.round + 1 }, (_, i) => `<button class="bid" data-bid="${i}">${i}</button>`).join('')}</div>` : ''}`;
    } else if (v.phase === 'roundEnd' || v.phase === 'gameOver') {
      action = renderRoundSummary(v);
    }

    const hand = `<div class="hand">${v.myHand.map((c) => {
      const playable = v.legalIds.includes(c.id);
      return cardHTML(c, { playable, dim: v.phase === 'playing' && myTurn && !playable });
    }).join('') || '<span class="muted">No cards in hand</span>'}</div>`;

    return `<section class="table">
      <div class="info">
        ${S.role === 'host' ? '<button class="ghost small end-game" data-act="abort">⏹ End game</button>' : ''}
        <div class="pill">Round <b>${v.round}</b> / ${v.maxRounds}</div>
        <div class="pill" title="Dealer this round">🃏 Dealer: <b>${esc(nameOf(v, v.dealerId))}</b></div>
        <div class="pill trumpbox ${v.trump !== v.baseTrump ? 'changed' : ''}" title="${v.trump !== v.baseTrump ? 'Changed by a Lighthouse for the rest of this round' : v.trumpSetting === 'random' ? 'Random trump: picked for this round' : SUIT_INFO[v.trump].name + ' are always trump'}">Trump: <b>${trumpText}</b>${v.trump !== v.baseTrump ? ' 🗼' : v.trumpSetting === 'random' ? ' 🎲' : ''}</div>
        ${v.dir < 0 ? '<div class="pill changed" title="A Riptide reversed the order of play">🌊 Play order reversed ↺</div>' : ''}
        ${me && me.bid !== null ? `<div class="pill">You: <b>${me.won}</b> of <b>${me.bid}</b></div>` : ''}
      </div>
      <div class="layout">
        <div class="center">
          <div class="status ${myTurn || (v.phase === 'bidding' && me && !me.hasBid) ? 'mine' : ''}">${status}</div>
          ${v.phase === 'bidding' ? `${action}<div class="hand-wrap bidding">${hand}</div>`
          : `${v.phase === 'reveal' ? reveal : trick}
          ${action}
          <div class="hand-wrap ${myTurn && v.phase === 'playing' ? 'active' : ''}">${hand}</div>`}
        </div>
        ${scoreboard}
      </div>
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
      <table><thead><tr><th></th><th>Bid</th><th>Won</th><th title="Captured 14s and Cannons (only with an exact bid)">Bonus</th><th>Points</th></tr></thead><tbody>
      ${v.players.map((p) => { const r = last.rows[p.id]; return `<tr><td>${esc(p.name)}</td><td>${r.bid}</td><td>${r.won}</td><td>${r.bonus ? '+' + r.bonus : '–'}</td>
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
    else if (S.status === 'connecting') $app.innerHTML = `<div class="panel center-msg"><div class="spinner"></div>${esc(S.connectMsg || 'Raising the sails… connecting')}</div>`;
    else if (S.status === 'error') $app.innerHTML = `<div class="panel center-msg"><p>${esc(S.error)}</p><a class="btn primary" href="${location.pathname}">Back to start</a></div>`;
    else if (S.view) {
      $app.innerHTML = (S.reconnecting ? '<div class="reconnect-banner"><div class="spinner small"></div>Lost the host. Reconnecting… (the game is saved, hang on)</div>' : '') +
        (S.view.phase === 'lobby' ? renderLobby(S.view) : renderTable(S.view));
    }
    tickCountdown();
    renderChat();
    renderVoice();
    if (document.getElementById('rules').open) renderRules();
  }

  // ---------- events ----------
  $app.addEventListener('click', (e) => {
    const t = e.target.closest('[data-go],[data-act],[data-bid],[data-card],[data-kick],[data-deck],[data-deck-reset],[data-lh-suit],[data-lh-cancel]');
    if (!t) return;
    if (t.dataset.go) {
      e.preventDefault();
      if (t.dataset.go === 'newroom') { history.replaceState(null, '', location.pathname); render(); return; }
      if (t.dataset.go === 'resume') { const d = loadSave(); if (d) hostCreate(store.get('bt-name', 'Captain'), d); return; }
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
    } else if (t.dataset.act === 'abort') {
      if (S.view.phase === 'gameOver' || confirm('End this game for everyone and go back to the lobby?')) act({ type: 'abort' });
    } else if (t.dataset.act === 'closeRoom') {
      if (S.view.players.length < 2 || confirm('Close the room? Everyone will be disconnected.')) hostCloseRoom();
    } else if (t.dataset.act) act({ type: t.dataset.act });
    else if (t.dataset.bid) act({ type: 'bid', value: Number(t.dataset.bid) });
    else if (t.dataset.card) {
      if (t.dataset.card.startsWith('lighthouse')) { S.lighthouse = t.dataset.card; render(); }
      else act({ type: 'play', cardId: t.dataset.card });
    }
    else if (t.dataset.lhSuit) { const id = S.lighthouse; S.lighthouse = null; act({ type: 'play', cardId: id, suit: t.dataset.lhSuit }); }
    else if ('lhCancel' in t.dataset) { S.lighthouse = null; render(); }
    else if (t.dataset.deck) act({ type: 'setDeck', kind: t.dataset.deck, count: Number(t.dataset.n) });
    else if ('deckReset' in t.dataset) act({ type: 'setDeck', reset: true });
    else if (t.dataset.kick) act({ type: 'kick', pid: t.dataset.kick });
  });
  $app.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.dataset && e.target.dataset.card) { e.preventDefault(); e.target.click(); }
  });
  $app.addEventListener('submit', (e) => e.preventDefault());
  $app.addEventListener('change', (e) => {
    if (e.target.id === 'bid-timer') act({ type: 'setTimer', value: Number(e.target.value) });
    if (e.target.id === 'trump-pick') act({ type: 'setTrump', value: e.target.value });
  });

  // The Rules window follows the deck the host set up (counts, and cards switched off).
  function renderRules() {
    const cfg = (S.view && S.view.deckConfig) || BT.defaultDeckConfig();
    const on = (k) => (cfg[k] || 0) > 0;
    const inRoom = !!(S.view && S.view.deckConfig);
    const off = Object.keys(SPECIAL_INFO).filter((k) => !on(k));
    document.getElementById('rules-deck-line').innerHTML = `${inRoom ? 'This room’s deck' : 'Default deck'}: <b>${BT.deckSize(cfg)}</b> cards ` +
      `(56 numbered + ${BT.deckSize(cfg) - 56} special).${inRoom ? '' : ' The host can change it in the lobby.'}`;
    document.getElementById('rules-specials').innerHTML =
      Object.entries(SPECIAL_INFO).filter(([k]) => on(k)).map(([k, sp]) =>
        `<div><span class="sp-icon">${sp.icon}</span><b>${sp.name} ×${cfg[k]}</b>: ${esc(sp.text)}</div>`).join('') +
      (on('whirlpool') && on('calm') ? '<div class="muted">Whirlpool and Calm Seas in the same trick: whichever was played first counts and cancels the other.</div>' : '') +
      '<div class="muted">If a trick has only cards that act as Fog, the first card played takes it.</div>' +
      (off.length ? `<div class="muted">Not in this deck: ${off.map((k) => SPECIAL_INFO[k].icon + ' ' + SPECIAL_INFO[k].name).join(', ')}.</div>` : '');
    document.getElementById('rules-lh-note').hidden = !on('lighthouse');
    const ts = (S.view && S.view.trumpSetting) || BT.BASE_TRUMP;
    document.getElementById('rules-trump').innerHTML = ts === 'random'
      ? '<b>Trump is a random suit, picked fresh each round</b>'
      : `<b>${SUIT_INFO[ts].icon} ${SUIT_INFO[ts].color} ${SUIT_INFO[ts].name} are always trump</b>`;
    document.getElementById('rules-cannon-bonus').hidden = !on('cannon');
  }
  document.getElementById('rules-btn').addEventListener('click', () => { renderRules(); document.getElementById('rules').showModal(); });
  // Leaving the page frees the room code right away, so a reload can reclaim it quickly.
  window.addEventListener('pagehide', () => { try { if (S.peer) S.peer.destroy(); } catch {} });
  // An unload handler keeps the browser from freezing this page in its back/forward cache, where it would
  // keep holding the room code and stop the reloaded page from reopening the room.
  window.addEventListener('unload', () => {});
  // A page brought back from the browser's back/forward cache has dead connections: start fresh.
  window.addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });
  window.addEventListener('beforeunload', (e) => {
    if (S.role === 'host' && S.game && S.game.phase !== 'lobby' && S.game.phase !== 'gameOver') { e.preventDefault(); e.returnValue = ''; }
  });

  if (typeof Peer === 'undefined') fail('Could not load the networking library. Check your internet connection and reload.');
  else {
    // After a reload, go straight back into the room this browser was in.
    const urlCode = (new URLSearchParams(location.search).get('room') || '').toUpperCase();
    const saved = loadSave();
    const myName = store.get('bt-name', '');
    if (urlCode && saved && saved.code === urlCode) hostCreate(myName || 'Captain', saved);
    else if (urlCode && urlCode === store.get('bt-joined', '') && myName) guestJoin(urlCode, myName);
    else render();
  }
})();
