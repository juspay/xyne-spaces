import CryptoKit
import Foundation
import Security

/// Opens a notification preview sent as transit ciphertext, with the app's transit key
/// (kept by TransitKeyModule.swift; the extension shares its Keychain group).
enum TransitPreview {
    /// Where TransitKeyModule.swift keeps the key and the app keeps the server's public keys.
    private static let keyService = "net.juspay.xynespaces.transit-key"
    private static let enclaveAccount = "secure-enclave"
    private static let keychainAccount = "keychain"
    private static let appGroupId = "group.net.juspay.xynespaces.share"
    private static let serverKeysKey = "lotus.transitServerKeys"
    private static let deriveInfo = Data("transit/v1".utf8)

    /// The plaintext of `ENC:v1|tk-<version>|<base64 iv‖ciphertext‖tag>`, nil when it cannot be opened.
    static func open(_ encoded: String) -> String? {
        let parts = encoded.split(separator: "|", maxSplits: 2, omittingEmptySubsequences: false)
        guard parts.count == 3, parts[0] == "ENC:v1", parts[1].hasPrefix("tk-"),
            let version = Int(parts[1].dropFirst(3)),
            let combined = Data(base64Encoded: String(parts[2])), combined.count > 12 + 16,
            let serverPoint = serverPublicKey(version: version),
            let serverKey = try? P256.KeyAgreement.PublicKey(x963Representation: serverPoint),
            let agreed = agree(with: serverKey)
        else { return nil }

        // Same key as keyring.ts deriveTransitKey: HKDF-SHA256, salt = clientPoint ‖ serverPoint.
        let key = agreed.secret.hkdfDerivedSymmetricKey(
            using: SHA256.self,
            salt: agreed.clientPoint + serverPoint,
            sharedInfo: deriveInfo,
            outputByteCount: 32)
        guard let box = try? AES.GCM.SealedBox(combined: combined),
            let plain = try? AES.GCM.open(box, using: key)
        else { return nil }
        return String(data: plain, encoding: .utf8)
    }

    /// The server's public point for `version`, from the list the app saved in the App Group.
    private static func serverPublicKey(version: Int) -> Data? {
        guard let json = UserDefaults(suiteName: appGroupId)?.string(forKey: serverKeysKey),
            let object = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any],
            let keys = object["keys"] as? [[String: Any]],
            let entry = keys.first(where: { ($0["version"] as? Int) == version }),
            let publicKey = entry["publicKey"] as? String
        else { return nil }
        return Data(base64Encoded: publicKey)
    }

    /// ECDH with the transit key, picked as TransitKeyModule.swift picks it.
    private static func agree(
        with serverKey: P256.KeyAgreement.PublicKey
    ) -> (clientPoint: Data, secret: SharedSecret)? {
        if SecureEnclave.isAvailable {
            guard let handle = readItem(account: enclaveAccount),
                let key = try? SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: handle),
                let secret = try? key.sharedSecretFromKeyAgreement(with: serverKey)
            else { return nil }
            return (key.publicKey.x963Representation, secret)
        }
        guard var raw = readItem(account: keychainAccount) else { return nil }
        defer { raw.resetBytes(in: 0..<raw.count) }
        guard let key = try? P256.KeyAgreement.PrivateKey(rawRepresentation: raw),
            let secret = try? key.sharedSecretFromKeyAgreement(with: serverKey)
        else { return nil }
        return (key.publicKey.x963Representation, secret)
    }

    /// No access group in the query: iOS searches every group the extension is entitled to.
    private static func readItem(account: String) -> Data? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keyService,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess else { return nil }
        return result as? Data
    }
}
