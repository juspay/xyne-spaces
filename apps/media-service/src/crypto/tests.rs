use super::*;

fn keypair() -> (String, String) {
    let secret = SecretKey::random(&mut OsRng);
    let hex = secret
        .to_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let point = secret.public_key().to_encoded_point(false);
    (hex, b64(point.as_bytes()))
}

pub fn opened(key: &[u8; 32], sealed: &[u8], aad: &[u8]) -> Vec<u8> {
    open(key, sealed, aad).unwrap()
}

/// Encrypts Opus packets as a LiveKit client with this shared key does.
pub fn seal_frame(secret: &str) -> impl Fn(&[u8]) -> Vec<u8> {
    let key = CallKey::new(secret);
    move |opus| {
        let iv = Aes128Gcm::generate_nonce(&mut OsRng);
        let (toc, rest) = opus.split_at(1);
        let sealed = key
            .frames
            .encrypt(
                &iv,
                Payload {
                    msg: rest,
                    aad: toc,
                },
            )
            .unwrap();
        [toc, &sealed, &iv, &[IV as u8, 0]].concat()
    }
}

#[test]
fn opens_a_call_key_only_for_its_call() {
    let ((media_hex, media_point), (service_hex, service_point)) = (keypair(), keypair());
    let media = Transit::parse(&format!("3:{media_hex}"), &format!("7:{service_point}")).unwrap();
    // The encryption service's side of the pair: this service is the client.
    let service = Transit::parse(&format!("7:{service_hex}"), "").unwrap();
    let key = service.gateway_key(&media_point).unwrap();
    let sealed = b64(&seal(&key, br#"{"callId":"room-1","key":"k3y"}"#, b""));
    let opened = media
        .open_call_key("room-1", &format!("ENC:v1|tk-7|{sealed}"))
        .unwrap();
    let frame = seal_frame("k3y")(&[0x78, 1, 2, 3]);
    assert_eq!(opened.open_frame(&frame).unwrap(), [0x78, 1, 2, 3]);

    for (call, value) in [
        ("room-2", format!("ENC:v1|tk-7|{sealed}")),
        ("room-1", format!("ENC:v1|tk-8|{sealed}")),
        ("room-1", sealed.clone()),
    ] {
        assert!(media.open_call_key(call, &value).is_err(), "{call} {value}");
    }
}

#[test]
fn a_frame_opens_only_whole_and_with_its_calls_key() {
    let frame = seal_frame("k")(&[0x78, 1, 2, 3]);
    let key = CallKey::new("k");
    assert!(key.open_frame(&frame).is_ok());
    assert!(CallKey::new("other").open_frame(&frame).is_err());
    assert!(key.open_frame(&frame[1..]).is_err());
    assert!(key.open_frame(&[]).is_err());
}

/// Ming's reply chunk as the egress gateway seals it (transit-proxy `voice.rs`).
pub fn seal_out(voice: &VoiceKey, seq: u64, pcm: &[u8]) -> Vec<u8> {
    seal(&voice.audio_out, pcm, &voice.aad("voice-out/v1", seq))
}

/// A turn's chunk as the gateway opens it.
pub fn open_in(voice: &VoiceKey, seq: u64, sealed: &[u8]) -> Result<Vec<u8>> {
    open(&voice.audio_in, sealed, &voice.aad("voice-in/v1", seq))
}

/// The same numbers as the gateway's test: HKDF-SHA256(K = 9…9, no salt, info).
#[test]
fn voice_keys_are_the_gateway_s() {
    let voice = VoiceKey::new("room-1", "s1", &[9; 32]);
    let hex = |k: &[u8; 32]| k.iter().map(|b| format!("{b:02x}")).collect::<String>();
    assert_eq!(
        hex(&voice.audio_in),
        "950da9f415b07ac0757b8abf8d53ec9a5d65aeb48281a9b66af9cd157035adcf"
    );
    assert_eq!(
        hex(&voice.audio_out),
        "65cde0eec72d4cb3248263e0a7a9f4e36f4ba215e181ac6b4dadaf44dd91eac4"
    );
    let sealed = voice.seal_in(3, b"pcm");
    assert_eq!(open_in(&voice, 3, &sealed).unwrap(), b"pcm");
    assert!(open_in(&voice, 4, &sealed).is_err());
    assert!(open_in(&VoiceKey::new("room-1", "s2", &[9; 32]), 3, &sealed).is_err());
    assert!(
        voice.open_out(3, &sealed).is_err(),
        "not the other direction"
    );
    assert_eq!(
        voice.open_out(5, &seal_out(&voice, 5, b"reply")).unwrap(),
        b"reply"
    );
}

#[test]
fn opens_a_voice_key_only_for_its_call_while_it_lasts() {
    let ((media_hex, media_point), (service_hex, service_point)) = (keypair(), keypair());
    let media = Transit::parse(&format!("3:{media_hex}"), &format!("7:{service_point}")).unwrap();
    let service = Transit::parse(&format!("7:{service_hex}"), "").unwrap();
    // The encryption service's `colleague/session`: the voice-key/v1 sibling of the transit key.
    let point = unb64(&media_point).unwrap();
    let seal_for = |info: &[u8], exp: u64| {
        let key = service
            .derive(&point, &[&point, &service.point()], info)
            .unwrap();
        let plain = format!(
            r#"{{"exp":{exp},"callId":"room-1","streamId":"s1","key":"{}"}}"#,
            b64(&[9; 32])
        );
        format!("7.{}", b64(&seal(&key, plain.as_bytes(), b"")))
    };
    let voice = media
        .open_voice_key("room-1", &seal_for(b"voice-key/v1", 2000), 1000)
        .unwrap();
    assert_eq!(voice.stream_id, "s1");
    assert!(
        !voice.expired(1999) && voice.expired(2000),
        "it serves until its own expiry"
    );
    assert_eq!(
        voice.audio_in,
        VoiceKey::new("room-1", "s1", &[9; 32]).audio_in
    );
    assert!(
        media
            .open_voice_key("room-2", &seal_for(b"voice-key/v1", 2000), 1000)
            .is_err()
    );
    assert!(
        media
            .open_voice_key("room-1", &seal_for(b"voice-key/v1", 2000), 2000)
            .is_err(),
        "expired"
    );
    assert!(
        media
            .open_voice_key("room-1", &seal_for(b"transit/v1", 2000), 1000)
            .is_err(),
        "not the transit key"
    );
}

#[test]
fn a_sealed_frame_opens_as_a_client_s() {
    let key = CallKey::new("k3y");
    let frame = key.seal_frame(&[0x78, 1, 2, 3]);
    assert_eq!(&frame[frame.len() - 2..], &[IV as u8, 0]);
    assert_eq!(key.open_frame(&frame).unwrap(), [0x78, 1, 2, 3]);
    assert!(CallKey::new("other").open_frame(&frame).is_err());
}
