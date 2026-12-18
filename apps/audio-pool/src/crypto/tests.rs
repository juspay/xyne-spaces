use super::*;

fn keypair() -> (String, String) {
    let secret = SecretKey::random(&mut OsRng);
    let hex: String = secret
        .to_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    (
        hex,
        B64.encode(secret.public_key().to_encoded_point(false).as_bytes()),
    )
}

#[test]
fn both_sides_derive_the_same_key() {
    let (a_hex, a_pub) = keypair();
    let (b_hex, b_pub) = keypair();
    let a = Transit::parse(&format!("1:{a_hex}"), &format!("1:{b_pub}")).unwrap();
    let b = Transit::parse(&format!("1:{b_hex}"), &format!("1:{a_pub}")).unwrap();
    // The salt is client ‖ server: `a` as the client, `b` as the server of the pair.
    let as_client = a.derive(&b.point, b"transit/v1").unwrap();
    assert_eq!(as_client, b.gateway_key(&a.point).unwrap());
    assert_ne!(as_client, a.gateway_key(&b.point).unwrap());
}

#[test]
fn opens_a_call_key_only_for_its_call() {
    let (client_hex, _) = keypair();
    let (_, server_pub) = keypair();
    let pool = Transit::parse(&format!("3:{client_hex}"), &format!("7:{server_pub}")).unwrap();
    let key = pool
        .derive(pool.server_point(7).unwrap(), b"transit/v1")
        .unwrap();
    let value = format!(
        "ENC:v1|tk-7|{}",
        B64.encode(seal(&key, br#"{"callId":"room-1","key":"k3y"}"#, b""))
    );
    assert_eq!(pool.open_call_key("room-1", &value).unwrap(), "k3y");
    assert!(pool.open_call_key("room-2", &value).is_err());
}

/// A sealedKey made as the backend's sealKeyForAgent makes it (node:crypto), for the pool's key.
#[test]
fn unseals_a_derived_call_key() {
    let (hex, server) = keypair();
    let pool = Transit::parse(&format!("1:{hex}"), &format!("1:{server}")).unwrap();
    let script = r#"
        const c = require('crypto');
        const [pub, room] = process.argv.slice(1);
        const eph = c.generateKeyPairSync('x25519');
        const peer = c.createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: Buffer.from(pub, 'base64').toString('base64url') }, format: 'jwk' });
        const wrap = Buffer.from(c.hkdfSync('sha256', c.diffieHellman({ privateKey: eph.privateKey, publicKey: peer }), Buffer.alloc(0), Buffer.from('xyne-agent-call-key:v1'), 32));
        const nonce = c.randomBytes(12);
        const ci = c.createCipheriv('aes-256-gcm', wrap, nonce); ci.setAAD(Buffer.from(room));
        const ct = Buffer.concat([ci.update('derived-key', 'utf8'), ci.final(), ci.getAuthTag()]);
        console.log(JSON.stringify({ ephemeralPublicKey: Buffer.from(eph.publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64'), nonce: nonce.toString('base64'), ciphertext: ct.toString('base64') }));
    "#;
    let Ok(out) = std::process::Command::new("node")
        .args(["-e", script, &pool.agent_public_key(), "room-1"])
        .output()
    else {
        return;
    };
    let sealed: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(
        pool.unseal_call_key("room-1", &sealed).unwrap(),
        "derived-key"
    );
    assert!(pool.unseal_call_key("room-2", &sealed).is_err());
}

#[test]
fn decrypts_a_livekit_frame_and_skips_injected_ones() {
    let cipher = frame_cipher("shared-key");
    let opus = [0x78u8, 1, 2, 3, 4];
    let iv = [9u8; 12];
    let ct = cipher
        .encrypt(
            &nonce(&iv),
            Payload {
                msg: &opus[1..],
                aad: &opus[..1],
            },
        )
        .unwrap();
    let frame = [&opus[..1], &ct, &iv, &[12, 0]].concat();
    assert_eq!(
        decrypt_frame(Some(&cipher), &frame, b"SIF")
            .unwrap()
            .unwrap(),
        opus
    );
    assert!(decrypt_frame(Some(&cipher), b"\xf8\xff\xfeSIF", b"SIF").is_none());
    assert!(decrypt_frame(Some(&cipher), b"", b"SIF").is_none());
    assert!(
        decrypt_frame(Some(&frame_cipher("other")), &frame, b"SIF")
            .unwrap()
            .is_err()
    );
    assert_eq!(decrypt_frame(None, &opus, b"SIF").unwrap().unwrap(), opus);
}

#[test]
fn data_packets_are_livekit_encrypted_packet_payloads() {
    let cipher = frame_cipher("k");
    let (iv, value) = encrypt_data(&cipher, "transcriptions", b"{}");
    let plain = cipher.decrypt(&nonce(&iv), value.as_slice()).unwrap();
    // field 1 (user) ⊃ field 2 (payload "{}") + field 4 (topic)
    assert_eq!(
        plain,
        [
            &[0x0a, 20, 0x12, 2][..],
            b"{}",
            &[0x22, 14],
            b"transcriptions"
        ]
        .concat()
    );
}
