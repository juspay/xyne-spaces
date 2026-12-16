// Runs inside the Google Meet page (installed with addInitScript before Meet's own
// code). Plain browser JS on purpose: Playwright serialises functions from source,
// and tsx/esbuild helpers (e.g. __name) don't exist in the page.
//
// 1. Wraps RTCPeerConnection so every remote audio track the page receives is kept.
// 2. startCapture() mixes those tracks with Web Audio and hands 48 kHz mono 16-bit
//    PCM to the bot's Node process (window.__xyneAudio, exposed by Playwright),
//    which publishes it to LiveKit. Nothing LiveKit runs in this page: Meet locks
//    down the browser objects livekit-client needs.
// 3. Works out who is speaking from the participant tiles (the talking indicator),
//    and tags every audio chunk with that speaker so Node can route it to a LiveKit
//    participant named after them.
// 4. state() reads what the meeting UI currently shows, for the Node side to act on.
// 5. startChat() opens Meet's chat panel and hands each message to Node
//    (window.__xyneChat) once: who sent it and what it says. It only reads the chat.
// Steps 3–5 read Meet's UI (MEET and CHAT below): when Meet changes its markup, fix it there.
(() => {
  if (window.top !== window || window.__xyneMeetBot) return;

  const SAMPLE_RATE = 48000;
  const remoteTracks = new Map();
  let audioContext = null;
  let mixer = null;

  function connectToMixer(entry) {
    if (!audioContext || entry.source) return;
    entry.source = audioContext.createMediaStreamSource(new MediaStream([entry.track]));
    entry.source.connect(mixer);
  }

  function addRemoteTrack(track) {
    if (!track || track.kind !== 'audio' || remoteTracks.has(track.id)) return;
    const entry = { track, source: null };
    remoteTracks.set(track.id, entry);
    connectToMixer(entry);
    track.addEventListener('ended', () => {
      if (entry.source) entry.source.disconnect();
      remoteTracks.delete(track.id);
    });
  }

  const NativePeerConnection = window.RTCPeerConnection;
  if (NativePeerConnection) {
    const PatchedPeerConnection = function (...args) {
      const pc = new NativePeerConnection(...args);
      pc.addEventListener('track', (event) => addRemoteTrack(event.track));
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
    // The leave button is already there while Meet is still connecting or in the lobby,
    // so it counts only once no joining message is shown.
    inCall: () => !!document.querySelector('[aria-label^="Leave call"]') && !hasText(MEET.TEXT.joining),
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
      removed: ["You've been removed from the meeting", 'removed you from the meeting'],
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

  function pageText() {
    return (document.body ? document.body.innerText : '').replace(/’/g, "'");
  }

  function hasText(phrases) {
    const text = pageText().toLowerCase();
    return phrases.some((phrase) => text.includes(phrase.toLowerCase()));
  }

  // ---- Active speaker ----
  const ACTIVITY_WINDOW_MS = 600;
  const MIN_ACTIVITY = 3;
  const activity = new Map();
  const tileNames = new Map();
  // The bot's own tile. Right after joining it looks like anyone else's tile (and its
  // video starting up looks like talking), so its id and name are remembered whenever it
  // is recognised, and nobody is credited until it is known.
  const selfTileIds = new Set();
  const selfNames = new Set();
  // How Meet names the bot's own account (set by the bot before this script).
  const BOT_NAME = (window.__xyneBotName || '').trim().toLowerCase();
  // Credit no one until the bot's own tile is known, or this long after joining.
  const SELF_GRACE_MS = 4000;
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

  /** Remembers the tiles Meet marks as the bot's own, for good. */
  function rememberMarkedSelfTiles(tiles) {
    for (const [id, tile] of tiles) {
      if (!MEET.isSelfTile(tile) && !isBotNamed(tile)) continue;
      selfTileIds.add(id);
      const name = MEET.tileName(tile);
      if (name) selfNames.add(name);
    }
  }

  function isBotNamed(tile) {
    const name = (MEET.tileName(tile) || '').trim().toLowerCase();
    return !!BOT_NAME && name === BOT_NAME;
  }

  function isSelf(id, tile) {
    if (MEET.isSelfTile(tile) || isBotNamed(tile)) return true;
    if (selfTileIds.has(id)) return true;
    const name = MEET.tileName(tile);
    return !!name && selfNames.has(name);
  }

  function currentSpeaker() {
    // Before the bot is in the call the page shows its own preview tile, and nobody in the
    // meeting is heard yet: no one to credit.
    if (!MEET.inCall()) return null;
    const now = performance.now();
    if (inCallSince === null) inCallSince = now;
    const all = participantTiles();
    rememberMarkedSelfTiles(all);
    // Until the bot knows its own tile, any tile could be it: credit no one (the audio is
    // held for the first real speaker).
    if (selfTileIds.size === 0 && now - inCallSince < SELF_GRACE_MS) return null;
    const tiles = new Map([...all].filter(([id, tile]) => !isSelf(id, tile)));
    // Just the bot and one other person: whoever is heard is them.
    if (selfTileIds.size > 0 && tiles.size === 1) {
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
      removed: hasText(T.removed),
      ended: hasText(T.ended),
      notFound: hasText(T.notFound),
      participants: MEET.participantCount(),
      aloneMessage: hasText(T.alone),
      remoteAudioTracks: remoteTracks.size,
      speaker: observer ? (currentSpeaker() || {}).name || null : null,
    };
  }

  function toBase64(int16) {
    const bytes = new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
  }

  async function startCapture() {
    if (audioContext) return true;
    if (typeof window.__xyneAudio !== 'function') throw new Error('audio sink is not exposed');
    audioContext = new AudioContext({ sampleRate: SAMPLE_RATE });
    mixer = audioContext.createGain();
    remoteTracks.forEach(connectToMixer);

    // ScriptProcessor needs no module URL (the page's CSP would block an AudioWorklet
    // blob). 4096 samples ≈ 85 ms per chunk.
    const processor = audioContext.createScriptProcessor(4096, 1, 1);
    watchTiles();
    processor.onaudioprocess = (event) => {
      const speaker = currentSpeaker();
      const input = event.inputBuffer.getChannelData(0);
      const pcm = new Int16Array(input.length);
      for (let i = 0; i < input.length; i++) {
        const s = Math.max(-1, Math.min(1, input[i]));
        pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      window.__xyneAudio(toBase64(pcm), speaker ? speaker.id : null, speaker ? speaker.name : null);
    };
    // A ScriptProcessor only runs while connected to an output; keep that silent.
    const silent = audioContext.createGain();
    silent.gain.value = 0;
    mixer.connect(processor);
    processor.connect(silent);
    silent.connect(audioContext.destination);
    await audioContext.resume();
    return true;
  }

  async function stopCapture() {
    if (observer) observer.disconnect();
    if (audioContext) await audioContext.close();
  }

  // ---- Meet's chat ----
  // button:  the toolbar button that shows the chat panel ("Chat with everyone").
  // message: one message in the panel; messageId(el) is Meet's id for it, stable for the call.
  // text:    inside a message, its text (the message itself when Meet has no such element).
  // Who sent it is the name Meet shows above a run of messages from one person: the nearest
  // enclosing element with a name of its own outside any message (see senderOf).
  const CHAT = {
    button: () =>
      document.querySelector('button[aria-label^="Chat with everyone"], [role="button"][aria-label^="Chat with everyone"]'),
    message: '[data-message-id]',
    messageId: (el) => el.getAttribute('data-message-id'),
    text: '[jsname="dTKtvb"]',
    // A time label shown beside the sender ("10:32 AM", "10:32").
    time: /^\d{1,2}:\d{2}(\s?[ap]\.?m\.?)?$/i,
    // Parts of a message that are controls, not what was said.
    controls: 'button, [role="button"], [aria-hidden="true"], i, svg',
  };
  const CHAT_SCAN_MS = 300;
  const CHAT_OPEN_EVERY_MS = 3000;
  const MAX_SENDER_DEPTH = 5;
  const chatSeen = new Set();
  let chatObserver = null;
  let chatScanTimer = null;
  let chatOpenTimer = null;
  let chatOpenClicks = 0;

  function ownText(el, skip) {
    const copy = el.cloneNode(true);
    copy.querySelectorAll(skip).forEach((node) => node.remove());
    return (copy.textContent || '').replace(/ /g, ' ');
  }

  function messageText(el) {
    const textEl = el.querySelector(CHAT.text) || el;
    return ownText(textEl, CHAT.controls).trim();
  }

  function isSenderName(text) {
    const name = (text || '').trim();
    return !!name && name.length <= 100 && !ICON_TEXT.test(name) && !CHAT.time.test(name);
  }

  /**
   * The name over the run of messages this one belongs to: the last name shown before it (in the
   * nearest enclosing element that has one), never text inside a message or a control.
   */
  function senderOf(el) {
    let node = el.parentElement;
    for (let depth = 0; node && depth < MAX_SENDER_DEPTH; depth++, node = node.parentElement) {
      let name = null;
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        if (!(text.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) break;
        const parent = text.parentElement;
        if (!parent || parent.closest(CHAT.message) || parent.closest(CHAT.controls)) continue;
        if (isSenderName(text.textContent)) name = text.textContent.trim();
      }
      if (name) return name;
    }
    return null;
  }

  // Shows the chat panel, and shows it again if it was closed. A toggle that doesn't say
  // whether it is pressed is clicked once only, so the bot never closes the panel itself.
  function openChat() {
    const button = CHAT.button();
    if (!button) return;
    const pressed = button.getAttribute('aria-pressed');
    if (pressed === 'true' || (pressed === null && chatOpenClicks > 0)) return;
    chatOpenClicks++;
    button.click();
  }

  function scanChat() {
    chatScanTimer = null;
    if (typeof window.__xyneChat !== 'function') return;
    document.querySelectorAll(CHAT.message).forEach((el) => {
      const id = CHAT.messageId(el);
      if (!id || chatSeen.has(id)) return;
      const text = messageText(el);
      // Meet can add a message before its text: read it on a later change.
      if (!text) return;
      chatSeen.add(id);
      window.__xyneChat(id, senderOf(el) || '', text, Date.now());
    });
  }

  function scheduleChatScan() {
    if (!chatScanTimer) chatScanTimer = setTimeout(scanChat, CHAT_SCAN_MS);
  }

  function startChat() {
    if (chatObserver) return true;
    if (typeof window.__xyneChat !== 'function') throw new Error('chat sink is not exposed');
    chatObserver = new MutationObserver(scheduleChatScan);
    chatObserver.observe(document.body, { childList: true, characterData: true, subtree: true });
    openChat();
    chatOpenTimer = setInterval(openChat, CHAT_OPEN_EVERY_MS);
    scheduleChatScan();
    return true;
  }

  function stopChat() {
    if (chatObserver) chatObserver.disconnect();
    if (chatOpenTimer) clearInterval(chatOpenTimer);
    if (chatScanTimer) clearTimeout(chatScanTimer);
    chatScanTimer = null;
    // What arrived since the last scan still goes out.
    scanChat();
  }

  window.__xyneMeetBot = { state, startCapture, stopCapture, startChat, stopChat };
})();
