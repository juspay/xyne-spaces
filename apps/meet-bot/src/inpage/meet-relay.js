// Runs inside the Google Meet page, before Meet's code and before meet-capture.js. Makes the media
// relay (the gateway's, port 3023) the page's only way to Meet's media:
//
// - Chrome's one ICE server is the relay, and it may use no other route.
// - Google is given the relay's certificate fingerprint in place of Chrome's, and Chrome the
//   relay's in place of Google's, so each does its handshake with the relay.
// - Meet's own code sees its own values everywhere it looks.
//
// The relay is told what it needs from the signalling (window.__xyneRelaySignal, exposed by the
// bot): Meet's ICE servers, both real fingerprints, which payload types are audio, and which header
// extension says how loud it is.
// window.__xyneRelay = { url, username, credential, fingerprint } is set before this script.
(() => {
  const relay = window.__xyneRelay;
  const Native = window.RTCPeerConnection;
  if (window.top !== window || !relay || !Native || window.__xyneRelayInstalled) return;
  window.__xyneRelayInstalled = true;

  const signal = (message) => window.__xyneRelaySignal(message);
  const FINGERPRINT = /^a=fingerprint:(\S+) (\S+)[ \t]*$/gm;
  const state = new WeakMap(); // per connection: its original configuration and fingerprints

  function fingerprints(sdp) {
    return [...sdp.matchAll(FINGERPRINT)].map(([, hash, value]) => {
      if (hash.toLowerCase() !== 'sha-256') throw new Error(`relay: ${hash} fingerprints are not supported`);
      return value.toUpperCase();
    });
  }

  const withFingerprint = (sdp, value) => sdp.replace(FINGERPRINT, `a=fingerprint:sha-256 ${value}`);

  // Which payload types are Opus, RED or video. Any other kind of audio is left out, and the
  // relay then drops it.
  function codecs(sdp) {
    const found = {};
    for (const section of sdp.split(/^m=/m).slice(1)) {
      const kind = section.slice(0, section.indexOf(' '));
      for (const [, pt, name] of section.matchAll(/^a=rtpmap:(\d+) ([^/\s]+)\//gm)) {
        if (kind === 'video') found[pt] = 'video';
        else if (kind === 'audio' && /^(opus|red)$/i.test(name)) found[pt] = name.toLowerCase();
      }
    }
    return found;
  }

  // The relay plays Chrome a tone while someone talks: Meet's talking animation needs a sound.
  function audioLevel(sdp) {
    const [, id] = sdp.match(/^a=extmap:(\d+)\S* urn:ietf:params:rtp-hdrext:ssrc-audio-level/m) || [];
    return id && Number(id);
  }

  const viaRelay = (config) => ({
    ...config,
    iceServers: [{ urls: relay.url, username: relay.username, credential: relay.credential }],
    iceTransportPolicy: 'relay',
  });

  function iceServers(config) {
    return ((config && config.iceServers) || []).map(({ urls, username, credential }) => ({
      urls: [].concat(urls || []),
      username: username || '',
      credential: credential || '',
    }));
  }

  const P = Native.prototype;
  const native = {
    createOffer: P.createOffer,
    createAnswer: P.createAnswer,
    setLocalDescription: P.setLocalDescription,
    setRemoteDescription: P.setRemoteDescription,
    setConfiguration: P.setConfiguration,
    getConfiguration: P.getConfiguration,
  };
  const getter = (name) => Object.getOwnPropertyDescriptor(P, name).get;
  const localDescription = getter('localDescription');

  function describe(description, fingerprint) {
    if (!description || !fingerprint) return description;
    return new RTCSessionDescription({ type: description.type, sdp: withFingerprint(description.sdp, fingerprint) });
  }

  for (const name of ['createOffer', 'createAnswer']) {
    P[name] = async function (...args) {
      const made = await native[name].apply(this, args.filter((a) => typeof a !== 'function'));
      const of = state.get(this);
      if (of) of.chrome = fingerprints(made.sdp)[0] || of.chrome;
      const result = { type: made.type, sdp: withFingerprint(made.sdp, relay.fingerprint) };
      // The old callback form.
      if (typeof args[0] === 'function') args[0](result);
      return result;
    };
  }

  P.setLocalDescription = async function (description, done) {
    const of = state.get(this);
    // Gathering starts with this call, and the relay needs Meet's servers by then.
    if (of) await signal({ iceServers: iceServers(of.config) });
    const own = description && description.sdp && of && of.chrome;
    const real = own ? { type: description.type, sdp: withFingerprint(description.sdp, of.chrome) } : description;
    await (real ? native.setLocalDescription.call(this, real) : native.setLocalDescription.call(this));
    const set = localDescription.call(this);
    if (set) {
      const [chrome] = fingerprints(set.sdp);
      if (of) of.chrome = chrome;
      await signal({ chrome: [chrome] });
    }
    if (typeof done === 'function') done();
  };

  P.setRemoteDescription = async function (description, done) {
    const google = description && description.sdp ? fingerprints(description.sdp) : [];
    if (google.length) {
      const of = state.get(this);
      if (of) of.google = google[0];
      await signal({ google: [...new Set(google)], codecs: codecs(description.sdp), audioLevel: audioLevel(description.sdp) });
      description = { type: description.type, sdp: withFingerprint(description.sdp, relay.fingerprint) };
    }
    await native.setRemoteDescription.call(this, description);
    if (typeof done === 'function') done();
  };

  for (const name of ['localDescription', 'currentLocalDescription', 'pendingLocalDescription']) {
    const get = getter(name);
    Object.defineProperty(P, name, { configurable: true, enumerable: true, get() { return describe(get.call(this), relay.fingerprint); } });
  }
  for (const name of ['remoteDescription', 'currentRemoteDescription', 'pendingRemoteDescription']) {
    const get = getter(name);
    Object.defineProperty(P, name, {
      configurable: true,
      enumerable: true,
      get() { return describe(get.call(this), (state.get(this) || {}).google); },
    });
  }

  P.setConfiguration = function (config) {
    const of = state.get(this);
    if (of) of.config = config || {};
    signal({ iceServers: iceServers(config) }).catch(() => {});
    return native.setConfiguration.call(this, viaRelay(config));
  };
  P.getConfiguration = function () {
    const { iceServers: servers = [], iceTransportPolicy = 'all' } = (state.get(this) || {}).config || {};
    return { ...native.getConfiguration.call(this), iceServers: servers, iceTransportPolicy };
  };

  const Relayed = function (config, ...rest) {
    const pc = new Native(viaRelay(config), ...rest);
    state.set(pc, { config: config || {} });
    return pc;
  };
  Relayed.prototype = P;
  Object.setPrototypeOf(Relayed, Native);
  P.constructor = Relayed;
  window.RTCPeerConnection = Relayed;
  if (window.webkitRTCPeerConnection) window.webkitRTCPeerConnection = Relayed;
})();
