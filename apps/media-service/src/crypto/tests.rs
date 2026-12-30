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

/// Whether `sealed` opens under `key` with `aad`.
pub fn opens(key: &[u8; 32], sealed: &[u8], aad: &[u8]) -> bool {
    open(key, sealed, aad).is_ok()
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
