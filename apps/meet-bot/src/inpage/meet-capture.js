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
// 4. watchPeople() instead of startCapture(), where the gateway hears the meeting and this
//    page has no audio: only tells who is speaking and who is here (window.__xyneSpeaker
//    and window.__xynePeople, exposed by the bot).
// 5. state() reads what the meeting UI currently shows, for the Node side to act on.
// Steps 3–5 read Meet's UI (MEET below): when Meet changes its markup, fix it there.
(() => {
  if (window.top !== window || window.__xyneMeetBot) return;

  const SAMPLE_RATE = 48000;
  const remoteTracks = new Map();
  const peerConnections = new Set();
  const iceErrors = new Set();
  let audioContext = null;
  let mixer = null;

  function connectToMixer(entry) {
    if (!audioContext || entry.source) return;
    const stream = new MediaStream([entry.track]);
    // Chrome decodes a call's track only while a media element plays it: with Web Audio alone
    // the packets arrive and the mixer gets silence. Muted, and never added to the page.
    entry.player = new Audio();
    entry.player.muted = true;
    entry.player.srcObject = stream;
    entry.player.play().catch(() => undefined);
    entry.source = audioContext.createMediaStreamSource(stream);
    entry.source.connect(mixer);
  }

  function addRemoteTrack(track) {
    if (!track || track.kind !== 'audio' || remoteTracks.has(track.id)) return;
    const entry = { track, source: null, player: null };
    remoteTracks.set(track.id, entry);
    connectToMixer(entry);
    track.addEventListener('ended', () => {
      if (entry.source) entry.source.disconnect();
      if (entry.player) entry.player.srcObject = null;
      remoteTracks.delete(track.id);
    });
  }

  const NativePeerConnection = window.RTCPeerConnection;
  if (NativePeerConnection) {
    const PatchedPeerConnection = function (...args) {
      const pc = new NativePeerConnection(...args);
      peerConnections.add(pc);
      pc.addEventListener('icecandidateerror', (event) => {
        // e.g. "701 turns:workspace.turns.goog:443": Meet's relay couldn't be reached.
        if (iceErrors.size < 10) iceErrors.add(`${event.errorCode} ${(event.url || '').split('?')[0]}`);
      });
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

  // Where the meeting's audio stands inside Chrome, as totals since joining. In order:
  // packetsReceived (it arrived), samplesDecoded (Chrome is playing it: stays 0 without a
  // working audio device), energy (it isn't silence). Numbers and states only.
  async function audioDiagnostics() {
    const received = { packetsReceived: 0, packetsLost: 0, bytesReceived: 0 };
    const decoded = { samplesDecoded: 0, samplesConcealed: 0, energy: 0 };
    const connections = [];
    for (const pc of peerConnections) {
      if (pc.connectionState === 'closed') {
        peerConnections.delete(pc);
        continue;
      }
      const stats = await pc.getStats();
      let route = null;
      stats.forEach((s) => {
        if (s.type === 'inbound-rtp' && s.kind === 'audio') {
          for (const key of Object.keys(received)) received[key] += s[key] || 0;
          decoded.samplesDecoded += s.totalSamplesReceived || 0;
          decoded.samplesConcealed += s.concealedSamples || 0;
          decoded.energy += s.totalAudioEnergy || 0;
        }
        if (s.type === 'transport' && s.selectedCandidatePairId) {
          const pair = stats.get(s.selectedCandidatePairId);
          const local = pair && stats.get(pair.localCandidateId);
          // e.g. "relay/tls" through Meet's relay. Never the addresses.
          if (local) route = `${local.candidateType}/${local.relayProtocol || local.protocol}`;
        }
      });
      connections.push(`${pc.connectionState}:${route}`);
    }
    const tracks = [...remoteTracks.values()];
    return {
      connections,
      iceErrors: [...iceErrors],
      ...received,
      ...decoded,
      energy: Number(decoded.energy.toFixed(6)),
      tracks: tracks.length,
      tracksMuted: tracks.filter(({ track }) => track.muted).length,
      tracksInMixer: tracks.filter(({ source }) => source).length,
      tracksPlaying: tracks.filter(({ player }) => player && !player.paused).length,
      audioContext: audioContext ? audioContext.state : null,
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

  const WATCH_EVERY_MS = 100;
  let watching = null;

  function watchPeople() {
    if (watching) return;
    watchTiles();
    let lastSpeaker = null;
    let lastPeople = null;
    watching = setInterval(() => {
      const { id = null, name = null } = currentSpeaker() || {};
      const speaker = JSON.stringify([id, name]);
      if (speaker !== lastSpeaker) window.__xyneSpeaker(id, name);
      lastSpeaker = speaker;
      const names = [...participantTiles()].filter(([tid, tile]) => !isSelf(tid, tile)).map(([tid, tile]) => tileName(tile, tid));
      const people = [...new Set(names.filter(Boolean))].sort();
      if (JSON.stringify(people) !== lastPeople) window.__xynePeople(people);
      lastPeople = JSON.stringify(people);
    }, WATCH_EVERY_MS);
  }

  async function stopCapture() {
    clearInterval(watching);
    if (observer) observer.disconnect();
    if (audioContext) await audioContext.close();
  }

  window.__xyneMeetBot = { state, screen, startCapture, watchPeople, stopCapture, audioDiagnostics };
})();
