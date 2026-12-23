import CryptoKit
import Foundation
import Security

/// Opens a message preview sent as transit ciphertext, with the transit key the app keeps for the
/// push's workspace (TransitKeyModule.swift). Only reads: the app alone creates and deletes keys.
enum TransitPreview {
    /// Where TransitKeyModule.swift keeps the keys, and bootstrapCache.ts the server's public ones.
    private static let keyService = "net.juspay.xynespaces.transit-key.scoped"
    private static let serverKeysKey = "transit-server-keys:v1"

    /// The text of `ENC:v1|tk-<version>|<base64 iv, ciphertext, tag>`; nil when it cannot be opened.
    static func open(_ encoded: String, workspaceId: String, appGroupId: String, mmkvId: String) -> String? {
        let parts = encoded.split(separator: "|", omittingEmptySubsequences: false)
        guard parts.count == 3, parts[1].hasPrefix("tk-"),
            let version = Int(parts[1].dropFirst(3)),
            let sealed = Data(base64Encoded: String(parts[2])),
            let serverKeys = NotificationCacheGetString(appGroupId, mmkvId, serverKeysKey),
            let serverPoint = serverPoint(version: version, in: serverKeys),
            let serverKey = try? P256.KeyAgreement.PublicKey(x963Representation: serverPoint),
            let (clientPoint, secret) = agree(with: serverKey, workspaceId: workspaceId)
        else { return nil }

        // As keyring.ts derives it: HKDF-SHA256, salt = clientPoint | serverPoint.
        let key = secret.hkdfDerivedSymmetricKey(
            using: SHA256.self,
            salt: clientPoint + serverPoint,
            sharedInfo: Data("transit/v1".utf8),
            outputByteCount: 32
        )
        guard let box = try? AES.GCM.SealedBox(combined: sealed),
            let plain = try? AES.GCM.open(box, using: key)
        else { return nil }
        return String(data: plain, encoding: .utf8)
    }

    private static func serverPoint(version: Int, in json: String) -> Data? {
        let object = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any]
        let keys = object?["keys"] as? [[String: Any]]
        let entry = keys?.first { $0["version"] as? Int == version }
        return (entry?["publicKey"] as? String).flatMap { Data(base64Encoded: $0) }
    }

    /// ECDH with the workspace's key, of the kind TransitKeyModule.swift makes on this device.
    private static func agree(
        with serverKey: P256.KeyAgreement.PublicKey, workspaceId: String
    ) -> (clientPoint: Data, secret: SharedSecret)? {
        if SecureEnclave.isAvailable {
            guard let handle = readItem(account: "secure-enclave.\(workspaceId)"),
                let key = try? SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: handle),
                let secret = try? key.sharedSecretFromKeyAgreement(with: serverKey)
            else { return nil }
            return (key.publicKey.x963Representation, secret)
        }
        guard var raw = readItem(account: "keychain.\(workspaceId)") else { return nil }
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
