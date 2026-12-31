// Runs inside the Google Meet page (installed with addInitScript before Meet's own
// code). Plain browser JS on purpose: Playwright serialises functions from source,
// and tsx/esbuild helpers (e.g. __name) don't exist in the page.
//
// 1. state() reads what the meeting UI currently shows, for the bot to act on.
// 2. watchSpeaker() works out who is speaking from the participant tiles (the talking
//    indicator) and tells the bot (window.__xyneSpeaker, exposed by Playwright). The page has
//    none of the meeting's audio: the Meet relay hears it (meet-relay.js).
// 3. connection() says how the page's media connections are doing, for the logs.
// Both read Meet's UI (MEET below): when Meet changes its markup, fix it there.
//
// People in the meeting choose what much of the page says (their names, chat, captions), so nothing
// that ends the meeting or picks the bot out may rest on text they can write.
(() => {
  if (window.top !== window || window.__xyneMeetBot) return;

  const peerConnections = new Set();
  const iceErrors = new Set();

  const NativePeerConnection = window.RTCPeerConnection;
  if (NativePeerConnection) {
    const PatchedPeerConnection = function (...args) {
      const pc = new NativePeerConnection(...args);
      peerConnections.add(pc);
      pc.addEventListener('icecandidateerror', (event) => {
        // e.g. "701 turns:workspace.turns.goog:443": Meet's relay couldn't be reached.
        if (iceErrors.size < 10) iceErrors.add(`${event.errorCode} ${(event.url || '').split('?')[0]}`);
      });
      return pc;
    };
    PatchedPeerConnection.prototype = NativePeerConnection.prototype;
    Object.setPrototypeOf(PatchedPeerConnection, NativePeerConnection);
    window.RTCPeerConnection = PatchedPeerConnection;
    if (window.webkitRTCPeerConnection) window.webkitRTCPeerConnection = PatchedPeerConnection;
  }

  // Icon fonts draw icons as literal text such as "frame_person" or "mic_off", so
  // those must never be taken for a name.
  const ICON_TEXT = /^[a-z0-9]+(_[a-z0-9]+)*$/;

  function cleanName(text) {
    const lines = (text || '').split('\n').map((l) => l.trim());
    return lines.find((l) => l && l.length <= 60 && !ICON_TEXT.test(l)) || null;
  }

  function isIcon(el) {
    const cls = typeof el.className === 'string' ? el.className : '';
    return el.getAttribute('aria-hidden') === 'true' || /icon|symbol/i.test(cls) || el.tagName === 'I';
  }

  // ---- Meet's UI ----
  // tile:      selector for one participant's tile; tileId(tile) gives a stable id.
  // speaking:  selectors present inside a tile while that person talks (checked first;
  //            otherwise the tile with the most class changes is taken as the speaker).
  // TEXT:      phrases the page shows in each situation.
  const MEET = {
    tile: '[data-participant-id]',
    tileId: (tile) => tile.getAttribute('data-participant-id'),
    speaking: ['.Oaajhc', '.HX2H7', '.wEsLMd', '.OgVli'],
    // Only the bot's own tile has its camera controls (Meet no longer marks it otherwise).
    isSelfTile: (tile) =>
      !!tile.querySelector(
        '[data-self-name], [aria-label="Backgrounds and effects"], [aria-label^="Reframe"], [aria-label="Apply visual effects"]',
      ),
    tileName: (tile) => {
      for (const el of tile.querySelectorAll('.notranslate')) {
        if (isIcon(el)) continue;
        const named = cleanName(el.textContent);
        if (named) return named;
      }
      return cleanName(tile.getAttribute('aria-label')) || cleanName(tile.innerText);
    },
    participantCount: () => participantTiles().size,
    // The leave button is already there while Meet is still connecting or in the lobby, so the
    // first time it counts only once no joining message is shown. From then on it decides alone:
    // someone could write such a message in the chat.
    inCall: () => {
      const canLeave = !!document.querySelector('[aria-label^="Leave call"]');
      if (canLeave && !hasText(MEET.TEXT.joining)) wasInCall = true;
      return canLeave && wasInCall;
    },
    nameInput: () => !!document.querySelector('input[aria-label="Your name"]'),
    TEXT: {
      blocked: ["You can't join this video call"],
      denied: ['denied your request to join', 'Someone in the call denied your request'],
      notAdmitted: ['No one responded to your request'],
      // Shown while Meet is still getting the bot in (the call controls may already show).
      joining: [
        'Still trying to get in',
        'Getting ready',
        'Asking to be let in',
        "You'll join the call when someone lets you in",
      ],
      removed: ["You've been removed from the meeting"],
      ended: [
        'You left the meeting',
        "You've left the meeting",
        'The meeting has ended',
        'This meeting has ended',
        'The call has ended',
      ],
      notFound: ['Check your meeting code', 'Invalid video call name', "This video call doesn't exist"],
      // Meet's own empty-meeting message, shown once everyone else has left.
      alone: ["You're the only one here", 'No one else is here'],
    },
  };

  // What a screen the bot is stuck on shows, for the logs: only these names, never page text.
  const SCREEN = {
    join_button: ['Join now', 'Ask to join', 'Join here too', 'Join anyway'],
    already_in_call_elsewhere: ['Switch here'],
    media_dialog: ['Do you want people to see and hear you'],
    connection_problem: ['encountered a problem joining', 'Check your connection', 'network connection', 'You are offline'],
    loading: ['Getting ready'],
    signed_out: ['Sign in'],
  };

  function screen() {
    return Object.keys(SCREEN).filter((name) => hasText(SCREEN[name]));
  }

  function pageText() {
    return (document.body ? document.body.innerText : '').replace(/’/g, "'");
  }

  function hasText(phrases) {
    const text = pageText().toLowerCase();
    return phrases.some((phrase) => text.includes(phrase.toLowerCase()));
  }

  // What Meet itself announces: a heading or dialog of its own, outside everything that shows what
  // people wrote. A notice is its whole line, so a name or message that contains one isn't one.
  const NOTICE = 'h1, h2, [role="heading"], [role="dialog"], [role="alertdialog"]';
  const PEOPLES = '[data-participant-id], [data-message-id], [role="list"], [role="log"], [aria-live]';

  function hasNotice(phrases) {
    const wanted = new Set(phrases.map((phrase) => phrase.toLowerCase()));
    return [...document.querySelectorAll(NOTICE)]
      .filter((el) => !el.closest(PEOPLES) && !el.querySelector(PEOPLES))
      .flatMap((el) => (el.innerText || '').replace(/’/g, "'").split('\n'))
      .some((line) => wanted.has(line.trim().replace(/\.$/, '').toLowerCase()));
  }

  // ---- Active speaker ----
  const ACTIVITY_WINDOW_MS = 600;
  const MIN_ACTIVITY = 3;
  const activity = new Map();
  const tileNames = new Map();
  // The bot's own tile. Right after joining it looks like anyone else's tile (and its
  // video starting up looks like talking), so its id is remembered once Meet marks it, and
  // nobody is credited until it is known.
  const selfTileIds = new Set();
  // How Meet names the bot's own account (set by the bot before this script).
  const BOT_NAME = (window.__xyneBotName || '').trim().toLowerCase();
  // Credit no one until the bot's own tile is known, or this long after joining.
  const SELF_GRACE_MS = 4000;
  let wasInCall = false;
  let inCallSince = null;
  let observer = null;

  function watchTiles() {
    if (observer || !document.body) return;
    observer = new MutationObserver((records) => {
      const now = performance.now();
      for (const record of records) {
        const target = record.target;
        const tile = target && target.closest ? target.closest(MEET.tile) : null;
        if (!tile) continue;
        const id = MEET.tileId(tile);
        if (!id) continue;
        const times = activity.get(id) || [];
        times.push(now);
        while (times.length && now - times[0] > ACTIVITY_WINDOW_MS) times.shift();
        activity.set(id, times);
      }
    });
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'], subtree: true });
  }

  function tileName(tile, id) {
    const named = MEET.tileName(tile);
    // The first good name for a tile sticks, so a flicker in the tile can't rename them.
    if (named && !tileNames.has(id)) tileNames.set(id, named);
    return tileNames.get(id) || null;
  }

  function participantTiles() {
    const tiles = new Map();
    document.querySelectorAll(MEET.tile).forEach((tile) => {
      const id = MEET.tileId(tile);
      if (id && !tiles.has(id)) tiles.set(id, tile);
    });
    return tiles;
  }

  /**
   * Remembers the tiles Meet marks as the bot's own, for good. Until it marks one, the bot's name
   * tells, if only one tile has it: anyone can call themselves that, and must not become the bot.
   */
  function rememberSelfTiles(tiles) {
    for (const [id, tile] of tiles) if (MEET.isSelfTile(tile)) selfTileIds.add(id);
    if (selfTileIds.size > 0) return [];
    const named = [...tiles].filter(([, tile]) => BOT_NAME && (MEET.tileName(tile) || '').trim().toLowerCase() === BOT_NAME);
    return named.length === 1 ? [named[0][0]] : [];
  }

  function currentSpeaker() {
    // Before the bot is in the call the page shows its own preview tile, and nobody in the
    // meeting is heard yet: no one to credit.
    if (!MEET.inCall()) return null;
    const now = performance.now();
    if (inCallSince === null) inCallSince = now;
    const all = participantTiles();
    const self = new Set([...rememberSelfTiles(all), ...selfTileIds]);
    // Until the bot knows its own tile, any tile could be it: credit no one.
    if (self.size === 0 && now - inCallSince < SELF_GRACE_MS) return null;
    const tiles = new Map([...all].filter(([id]) => !self.has(id)));
    // Just the bot and one other person: whoever is heard is them.
    if (self.size > 0 && tiles.size === 1) {
      const [[id, tile]] = tiles;
      const name = tileName(tile, id);
      if (name) return { id, name };
    }
    for (const [id, tile] of tiles) {
      if (MEET.speaking.some((selector) => tile.querySelector(selector))) return { id, name: tileName(tile, id) };
    }
    let best = null;
    let bestCount = MIN_ACTIVITY - 1;
    for (const [id, tile] of tiles) {
      const recent = (activity.get(id) || []).filter((t) => now - t <= ACTIVITY_WINDOW_MS).length;
      if (recent > bestCount) {
        bestCount = recent;
        best = { id, name: tileName(tile, id) };
      }
    }
    return best;
  }

  function state() {
    const T = MEET.TEXT;
    return {
      inCall: MEET.inCall(),
      nameInput: MEET.nameInput(),
      blocked: hasText(T.blocked),
      denied: hasText(T.denied),
      notAdmitted: hasText(T.notAdmitted),
      removed: hasNotice(T.removed),
      ended: hasNotice(T.ended),
      notFound: hasText(T.notFound),
      participants: MEET.participantCount(),
      aloneMessage: hasText(T.alone),
      speaker: observer ? (currentSpeaker() || {}).name || null : null,
    };
  }

  // How Meet's media connections are doing. The packets are the relay's tone, not the meeting.
  async function connection() {
    let packetsReceived = 0;
    const connections = [];
    for (const pc of peerConnections) {
      if (pc.connectionState === 'closed') {
        peerConnections.delete(pc);
        continue;
      }
      const stats = await pc.getStats();
      let route = null;
      stats.forEach((s) => {
        if (s.type === 'inbound-rtp' && s.kind === 'audio') packetsReceived += s.packetsReceived || 0;
        if (s.type === 'transport' && s.selectedCandidatePairId) {
          const pair = stats.get(s.selectedCandidatePairId);
          const local = pair && stats.get(pair.localCandidateId);
          // "relay/tcp" through the Meet relay. Never the addresses.
          if (local) route = `${local.candidateType}/${local.relayProtocol || local.protocol}`;
        }
      });
      connections.push(`${pc.connectionState}:${route}`);
    }
    return { connections, iceErrors: [...iceErrors], packetsReceived };
  }

  const WATCH_EVERY_MS = 100;
  let watching = null;

  function watchSpeaker() {
    if (watching) return;
    watchTiles();
    let last = null;
    watching = setInterval(() => {
      const { id = null, name = null } = currentSpeaker() || {};
      const speaker = JSON.stringify([id, name]);
      if (speaker !== last) window.__xyneSpeaker(id, name);
      last = speaker;
    }, WATCH_EVERY_MS);
  }

  function stop() {
    clearInterval(watching);
    if (observer) observer.disconnect();
  }

  window.__xyneMeetBot = { state, screen, connection, watchSpeaker, stop };
})();
