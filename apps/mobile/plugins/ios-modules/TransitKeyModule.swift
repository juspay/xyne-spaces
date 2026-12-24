//
//  TransitKeyModule.swift
//  Lotus
//
//  The transit keys on iOS, ECDH P-256 keys that need no user authentication (so they never
//  prompt). There is one key per scope (a workspace id), created on first use and all deleted by
//  clearScopedKeys, and one device key that clearScopedKeys keeps. Every key on a device is of
//  one kind:
//
//  - Secure Enclave keys: ECDH runs inside the Enclave. The Enclave hands out only an encrypted
//    handle to each key, usable by this phone's Enclave alone, which is kept in the Keychain;
//    deleting the handle destroys the key. Every iPhone that runs the app has a Secure Enclave.
//  - Keychain keys, only where there is no Enclave (the Simulator): keys made in software whose
//    private keys are kept in the Keychain, encrypted by iOS, and read back only for each ECDH.
//
//  Which kind is decided by whether the device has an Enclave, never by a failure: an Enclave key
//  that cannot be made or used fails the call loudly (and is retried), it is never replaced by a
//  Keychain key. All are Keychain items in an access group of their own, shared only with the
//  notification extension, which reads them to open message previews (TransitPreview.swift).
//  They are usable after the first unlock since boot, never in backups
//  and never moved to another phone; the Enclave keys themselves are usable on the same terms. A
//  public key changes only when its key is broken or cleared. Only public keys and ECDH results
//  leave this module.
//

import CryptoKit
import CryptoTokenKit
import Foundation
import React
import Security

/// The transit key, whichever kind it is.
private protocol TransitKey {
  /// 0x04 ‖ X ‖ Y.
  var publicPoint: Data { get }
  var storage: String { get }
  /// ECDH: the 32-byte X coordinate, big-endian, as WebCrypto and Android give it.
  func agree(_ serverKey: P256.KeyAgreement.PublicKey) throws -> Data
}

@objc(LotusTransitKey)
class TransitKeyModule: NSObject {

  @objc static func requiresMainQueueSetup() -> Bool { false }

  /// The device key's public key, as getScopedPublicKey gives it.
  // Legacy (binary without scoped transit keys): remove once those binaries are unsupported.
  @objc
  func getPublicKey(
    _ resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    Self.queue.async {
      do {
        let key = try Self.checkedKey()
        resolve(["publicKey": key.publicPoint.base64EncodedString(), "storage": key.storage])
      } catch {
        Self.fail(reject, error)
      }
    }
  }

  /// ECDH with the device key, as deriveScopedSharedSecret does it.
  // Legacy (binary without scoped transit keys): remove once those binaries are unsupported.
  @objc
  func deriveSharedSecret(
    _ serverPoint: String,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    Self.queue.async {
      do {
        guard let point = Data(base64Encoded: serverPoint) else {
          throw TransitKeyError.badServerPoint
        }
        var secret = try Self.checkedKey().agree(Self.serverPublicKey(point))
        defer { secret.resetBytes(in: 0..<secret.count) }
        resolve(secret.base64EncodedString())
      } catch {
        Self.fail(reject, error)
      }
    }
  }

  /// The key kept for `scope`, created on first use. Resolves `{ publicKey: base64 65-byte point,
  /// storage: "secure_enclave" | "keychain" }`.
  @objc
  func getScopedPublicKey(
    _ scope: String,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    Self.queue.async {
      do {
        let key = try Self.scopedKey(scope)
        resolve(["publicKey": key.publicPoint.base64EncodedString(), "storage": key.storage])
      } catch {
        Self.fail(reject, error)
      }
    }
  }

  /// ECDH between the key kept for `scope` and a server's base64 uncompressed P-256 point;
  /// resolves the base64 32-byte secret.
  @objc
  func deriveScopedSharedSecret(
    _ scope: String,
    serverPoint: String,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    Self.queue.async {
      do {
        let key = try Self.scopedKey(scope)
        guard let point = Data(base64Encoded: serverPoint) else {
          throw TransitKeyError.badServerPoint
        }
        var secret = try key.agree(Self.serverPublicKey(point))
        defer { secret.resetBytes(in: 0..<secret.count) }
        resolve(secret.base64EncodedString())
      } catch {
        Self.fail(reject, error)
      }
    }
  }

  /// Deletes every scoped key's Keychain item; the device key is kept.
  @objc
  func clearScopedKeys(
    _ resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    Self.queue.async {
      do {
        try Self.clearScoped()
        resolve(nil)
      } catch {
        Self.fail(reject, error)
      }
    }
  }

  /// Decrypts a downloaded file container (@xyne/shared file-container.ts) into `destinationPath`,
  /// replacing what is there only once every chunk is verified. JS reads the header; this gets
  /// its length, the chunk size and the base64 AES key.
  @objc
  func decryptFile(
    _ containerPath: String,
    destinationPath: String,
    key: String,
    headerLength: Double,
    chunkSize: Double,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    DispatchQueue.global(qos: .userInitiated).async {
      do {
        try Self.decryptContainer(
          at: URL(fileURLWithPath: containerPath),
          to: URL(fileURLWithPath: destinationPath),
          key: SymmetricKey(data: Data(base64Encoded: key) ?? Data()),
          headerLength: Int(headerLength),
          chunkSize: Int(chunkSize)
        )
        resolve(nil)
      } catch {
        reject("FILE_DECRYPT_ERROR", "Could not decrypt the file: \(error)", error)
      }
    }
  }

  /// Encrypts a file for upload into a file container at `destinationPath`. JS makes the header
  /// (base64) and deletes the container.
  @objc
  func encryptFile(
    _ sourcePath: String,
    destinationPath: String,
    key: String,
    header: String,
    chunkSize: Double,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    DispatchQueue.global(qos: .userInitiated).async {
      do {
        try Self.encryptContainer(
          from: URL(fileURLWithPath: sourcePath),
          to: URL(fileURLWithPath: destinationPath),
          key: SymmetricKey(data: Data(base64Encoded: key) ?? Data()),
          header: Data(base64Encoded: header) ?? Data(),
          chunkSize: Int(chunkSize)
        )
        resolve(nil)
      } catch {
        reject("FILE_ENCRYPT_ERROR", "Could not encrypt the file: \(error)", error)
      }
    }
  }

  // MARK: - Files

  /// header | index u32 BE | last u8
  private static func chunkAAD(_ header: Data, index: UInt32, last: Bool) -> Data {
    var aad = header
    withUnsafeBytes(of: index.bigEndian) { aad.append(contentsOf: $0) }
    aad.append(last ? 1 : 0)
    return aad
  }

  /// One chunk in memory at a time. An empty file is one empty chunk.
  private static func encryptContainer(
    from source: URL, to destination: URL, key: SymmetricKey, header: Data, chunkSize: Int
  ) throws {
    let input = try FileHandle(forReadingFrom: source)
    defer { try? input.close() }
    var remaining = Int(try input.seekToEnd())
    try input.seek(toOffset: 0)

    FileManager.default.createFile(atPath: destination.path, contents: nil)
    let output = try FileHandle(forWritingTo: destination)
    defer { try? output.close() }
    try output.write(contentsOf: header)

    var index: UInt32 = 0
    repeat {
      try autoreleasepool {
        let length = min(remaining, chunkSize)
        let plain = length == 0 ? Data() : try input.read(upToCount: length) ?? Data()
        guard plain.count == length else { throw CocoaError(.fileReadCorruptFile) }
        remaining -= length
        let aad = chunkAAD(header, index: index, last: remaining == 0)
        let box = try AES.GCM.seal(plain, using: key, authenticating: aad)
        // iv (12) | ciphertext | tag (16)
        try output.write(contentsOf: box.nonce + box.ciphertext + box.tag)
      }
      index += 1
    } while remaining > 0
    try output.close()
  }

  /// One chunk in memory at a time, so a long recording does not have to fit.
  private static func decryptContainer(
    at source: URL, to destination: URL, key: SymmetricKey, headerLength: Int, chunkSize: Int
  ) throws {
    let files = FileManager.default
    let input = try FileHandle(forReadingFrom: source)
    defer { try? input.close() }
    var remaining = Int(try input.seekToEnd()) - headerLength
    try input.seek(toOffset: 0)
    let header = try input.read(upToCount: headerLength) ?? Data()

    let part = destination.appendingPathExtension("part")
    files.createFile(atPath: part.path, contents: nil)
    defer { try? files.removeItem(at: part) }
    let output = try FileHandle(forWritingTo: part)
    defer { try? output.close() }

    var index: UInt32 = 0
    repeat {
      try autoreleasepool {
        // iv (12) | ciphertext | tag (16)
        let record = try input.read(upToCount: min(remaining, chunkSize + 28)) ?? Data()
        remaining -= record.count
        let aad = chunkAAD(header, index: index, last: remaining == 0)
        let box = try AES.GCM.SealedBox(combined: record)
        try output.write(contentsOf: AES.GCM.open(box, using: key, authenticating: aad))
      }
      index += 1
    } while remaining > 0
    try output.close()

    if files.fileExists(atPath: destination.path) {
      _ = try files.replaceItemAt(destination, withItemAt: part)
    } else {
      try files.moveItem(at: part, to: destination)
    }
  }

  // MARK: - Keys

  /// One Keychain item.
  fileprivate struct KeychainItem {
    let service: String
    let account: String
  }

  /// Where one key is kept: the item for an Enclave key's handle, or for a Keychain key.
  private struct KeySlot {
    let enclave: KeychainItem
    let keychain: KeychainItem
  }

  private enum TransitKeyError: Error, CustomStringConvertible {
    case badServerPoint
    case badScope
    case noSecureEnclave
    case corruptItem
    case selfCheckFailed
    case keychain(OSStatus)
    case noAccessGroup

    var description: String {
      switch self {
      case .badServerPoint:
        return "serverPoint must be a base64 65-byte uncompressed P-256 point"
      case .badScope: return "scope must be 1 to 48 letters, digits, - or _"
      case .noSecureEnclave: return "No Secure Enclave on this device"
      case .corruptItem: return "Stored transit key is corrupt"
      case .selfCheckFailed: return "Transit key agreement self-check failed"
      case .keychain(let status): return "Keychain error \(status)"
      case .noAccessGroup: return "Cannot read this app's Keychain access group"
      }
    }
  }

  /// The Secure Enclave key, which runs the ECDH itself.
  private struct EnclaveKey: TransitKey {
    let privateKey: SecureEnclave.P256.KeyAgreement.PrivateKey
    var publicPoint: Data { privateKey.publicKey.x963Representation }
    let storage = "secure_enclave"

    func agree(_ serverKey: P256.KeyAgreement.PublicKey) throws -> Data {
      try privateKey.sharedSecretFromKeyAgreement(with: serverKey).withUnsafeBytes { Data($0) }
    }
  }

  /// A software key kept in the Keychain, read back for each ECDH.
  private struct KeychainKey: TransitKey {
    let item: KeychainItem
    let publicPoint: Data
    let storage = "keychain"

    func agree(_ serverKey: P256.KeyAgreement.PublicKey) throws -> Data {
      let stored = try TransitKeyModule.readItem(item)
      guard var raw = stored else { throw TransitKeyError.corruptItem }
      defer { raw.resetBytes(in: 0..<raw.count) }
      let privateKey = try P256.KeyAgreement.PrivateKey(rawRepresentation: raw)
      guard privateKey.publicKey.x963Representation == publicPoint else {
        throw TransitKeyError.corruptItem
      }
      return try privateKey.sharedSecretFromKeyAgreement(with: serverKey)
        .withUnsafeBytes { Data($0) }
    }
  }

  private static let errorCode = "TRANSIT_KEY_ERROR"
  private static let service = "net.juspay.xynespaces.transit-key"
  // Legacy (binary without scoped transit keys): remove once those binaries are unsupported.
  private static let deviceSlot = KeySlot(
    enclave: KeychainItem(service: service, account: "secure-enclave"),
    keychain: KeychainItem(service: service, account: "keychain"))
  /// Every scoped key's item is under this service, with the account `secure-enclave.<scope>` or
  /// `keychain.<scope>`, so clearScopedKeys deletes them all by service.
  private static let scopedService = "\(service).scoped"
  /// A workspace id, as JS checks it; nothing else becomes part of an account.
  private static let scopePattern = "\\A[A-Za-z0-9_-]{1,48}\\z"
  /// The end of this app's own group, `<bundle id>.transit-key`, filled in at prebuild; the app id
  /// prefix in front of it is read at runtime (see transitKeyGroup).
  private static let groupSuffix = "__TRANSIT_KEY_GROUP_SUFFIX__"

  /// One queue for every key call, so two calls never create the key twice.
  private static let queue = DispatchQueue(label: "net.juspay.xynespaces.transit-key")

  /// The device key, checked once per process; used only on `queue`.
  // Legacy (binary without scoped transit keys): remove once those binaries are unsupported.
  private static var cached: TransitKey?

  /// Scoped keys checked this process, by scope; used only on `queue`.
  private static var scopedCached: [String: TransitKey] = [:]

  /// The full access group once resolved; used only on `queue`.
  private static var accessGroup: String?

  // Legacy (binary without scoped transit keys): remove once those binaries are unsupported.
  private static func checkedKey() throws -> TransitKey {
    if let cached { return cached }
    let key = try selectKey(deviceSlot)
    cached = key
    return key
  }

  private static func scopedKey(_ scope: String) throws -> TransitKey {
    guard scope.range(of: scopePattern, options: .regularExpression) != nil else {
      throw TransitKeyError.badScope
    }
    if let key = scopedCached[scope] { return key }
    let key = try selectKey(
      KeySlot(
        enclave: KeychainItem(service: scopedService, account: "secure-enclave.\(scope)"),
        keychain: KeychainItem(service: scopedService, account: "keychain.\(scope)")))
    scopedCached[scope] = key
    return key
  }

  /// Deletes every item under the scoped service: an Enclave key goes with its handle.
  private static func clearScoped() throws {
    scopedCached.removeAll()
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: scopedService,
      kSecAttrAccessGroup as String: try transitKeyGroup(),
    ]
    let status = SecItemDelete(query as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw TransitKeyError.keychain(status)
    }
  }

  /// The device's kind of store, for one key. Any failure other than the stored key being broken
  /// (a locked phone, a Keychain error, an Enclave that cannot make a key) fails this call with
  /// nothing cached, so the next call retries the same store.
  /// - A Secure Enclave: the stored Enclave key, else (none yet, or a broken one now deleted) a
  ///   new one.
  /// - No Secure Enclave (the Simulator): the Keychain key.
  private static func selectKey(_ slot: KeySlot) throws -> TransitKey {
    guard SecureEnclave.isAvailable else { return try keychainKey(slot.keychain) }
    if let key = try storedEnclaveKey(slot.enclave) { return key }
    return try newEnclaveKey(slot.enclave)
  }

  /// Rejections name the device's kind of store, "secure_enclave" or "keychain", ahead of the
  /// reason.
  private static func fail(_ reject: RCTPromiseRejectBlock, _ error: Error) {
    let storage = SecureEnclave.isAvailable ? "secure_enclave" : "keychain"
    NSLog("[TransitKey] No transit key from the %@ store: %@", storage, describe(error))
    reject(errorCode, "\(storage): \(describe(error))", error)
  }

  /// The Enclave says the key object is corrupt or gone, or agreement worked but gave the wrong
  /// secret. Never any other error from agreement: that is the phone (say, locked), not the key.
  private static func isBrokenEnclaveKey(_ error: Error) -> Bool {
    if let error = error as? TKError {
      return [.corruptedData, .objectNotFound].contains(error.code)
    }
    if case TransitKeyError.selfCheckFailed = error { return true }
    return false
  }

  /// The stored Keychain key's bytes are unreadable, or it gives the wrong secret. Its agreement
  /// runs in software, so a locked phone cannot cause either; a Keychain error never counts.
  private static func isBrokenKeychainKey(_ error: Error) -> Bool {
    if error is CryptoKitError { return true }
    if let error = error as? TransitKeyError {
      switch error {
      case .corruptItem, .selfCheckFailed: return true
      default: return false
      }
    }
    return false
  }

  /// Runs ECDH once with a throwaway software key and checks both sides agree, so a key that
  /// cannot do key agreement is caught here, not by the server.
  private static func selfChecked(_ key: TransitKey) throws -> TransitKey {
    let probe = P256.KeyAgreement.PrivateKey()
    var ours = try key.agree(probe.publicKey)
    var theirs = try probe.sharedSecretFromKeyAgreement(with: serverPublicKey(key.publicPoint))
      .withUnsafeBytes { Data($0) }
    let matches = ours == theirs
    ours.resetBytes(in: 0..<ours.count)
    theirs.resetBytes(in: 0..<theirs.count)
    guard matches else { throw TransitKeyError.selfCheckFailed }
    return key
  }

  /// The stored Enclave key once it passes the self-check; nil when there is none, or when the
  /// Enclave rejects it as broken (it is then deleted). Any other failure is thrown and the key
  /// is kept: an error from key agreement (say, on a locked phone) never deletes it.
  private static func storedEnclaveKey(_ item: KeychainItem) throws -> TransitKey? {
    guard let handle = try readItem(item) else { return nil }
    let privateKey: SecureEnclave.P256.KeyAgreement.PrivateKey
    do {
      privateKey = try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: handle)
    } catch {
      // The Enclave cannot open this handle: from another phone, or after an Enclave reset.
      NSLog(
        "[TransitKey] The Secure Enclave rejected the stored key; replacing it: %@",
        describe(error))
      try deleteItem(item)
      return nil
    }
    do {
      return try selfChecked(EnclaveKey(privateKey: privateKey))
    } catch where isBrokenEnclaveKey(error) {
      NSLog("[TransitKey] Stored Secure Enclave key is broken; replacing it: %@", describe(error))
      try deleteItem(item)
      return nil
    }
  }

  private static func newEnclaveKey(_ item: KeychainItem) throws -> TransitKey {
    // Usable after the first unlock since boot, like the Keychain items, so a push or VoIP wake on
    // a locked phone can use it (CryptoKit's default allows only an unlocked phone). No user
    // presence, so it never prompts.
    var accessError: Unmanaged<CFError>?
    guard
      let access = SecAccessControlCreateWithFlags(
        nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, .privateKeyUsage, &accessError)
    else {
      throw accessError.map { $0.takeRetainedValue() as Error } ?? TransitKeyError.noSecureEnclave
    }
    let privateKey = try SecureEnclave.P256.KeyAgreement.PrivateKey(accessControl: access)
    let key = try selfChecked(EnclaveKey(privateKey: privateKey))
    // Kept only once it has passed, so a bad key is never stored for later launches.
    try writeItem(item, data: privateKey.dataRepresentation)
    return key
  }

  private static func keychainKey(_ item: KeychainItem) throws -> TransitKey {
    if var raw = try readItem(item) {
      defer { raw.resetBytes(in: 0..<raw.count) }
      do {
        let privateKey = try P256.KeyAgreement.PrivateKey(rawRepresentation: raw)
        let publicPoint = privateKey.publicKey.x963Representation
        return try selfChecked(KeychainKey(item: item, publicPoint: publicPoint))
      } catch where isBrokenKeychainKey(error) {
        NSLog(
          "[TransitKey] Stored Keychain key is unusable; creating a new one: %@", describe(error))
        try deleteItem(item)
      }
    }
    let privateKey = P256.KeyAgreement.PrivateKey()
    var raw = privateKey.rawRepresentation
    defer { raw.resetBytes(in: 0..<raw.count) }
    try writeItem(item, data: raw)
    return try selfChecked(
      KeychainKey(item: item, publicPoint: privateKey.publicKey.x963Representation))
  }

  // MARK: - Keychain

  /// This app's own group, `<app id prefix>.<bundle id>.transit-key`. The prefix is read at
  /// runtime: it is that of whichever team signed this build (an enterprise or CI profile too),
  /// which a team ID fixed at prebuild may not match, and every call would then fail.
  private static func transitKeyGroup() throws -> String {
    if let accessGroup { return accessGroup }
    let group = "\(try appIdentifierPrefix()).\(groupSuffix)"
    accessGroup = group
    return group
  }

  /// The app id prefix, from the group iOS gives an item saved without one: the app's default
  /// group, `<prefix>.<bundle id>`, first in its keychain-access-groups. The probe item holds no
  /// data.
  private static func appIdentifierPrefix() throws -> String {
    var query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "\(service).probe",
      kSecAttrAccount as String: "app-identifier-prefix",
      kSecReturnAttributes as String: true,
    ]
    var result: AnyObject?
    var status = SecItemCopyMatching(query as CFDictionary, &result)
    if status == errSecItemNotFound {
      query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
      status = SecItemAdd(query as CFDictionary, &result)
    }
    guard status == errSecSuccess else { throw TransitKeyError.keychain(status) }
    guard let attributes = result as? [String: Any],
      let group = attributes[kSecAttrAccessGroup as String] as? String,
      let prefix = group.split(separator: ".").first
    else { throw TransitKeyError.noAccessGroup }
    return String(prefix)
  }

  private static func baseQuery(_ item: KeychainItem) throws -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: item.service,
      kSecAttrAccount as String: item.account,
      kSecAttrAccessGroup as String: try transitKeyGroup(),
    ]
  }

  fileprivate static func readItem(_ item: KeychainItem) throws -> Data? {
    var query = try baseQuery(item)
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: AnyObject?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess else { throw TransitKeyError.keychain(status) }
    guard let data = result as? Data else { throw TransitKeyError.corruptItem }
    return data
  }

  /// Replaces the item in one step when it exists, else adds it: the stored value is never
  /// deleted first, so a failed write or a killed app cannot lose it.
  private static func writeItem(_ item: KeychainItem, data: Data) throws {
    let query = try baseQuery(item)
    // After the first unlock since boot, so background work can use it; never in backups and
    // never moved to another phone.
    let attributes: [String: Any] = [
      kSecValueData as String: data,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    var status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
    if status == errSecItemNotFound {
      status = SecItemAdd(query.merging(attributes) { $1 } as CFDictionary, nil)
      // Added in between: update it instead.
      if status == errSecDuplicateItem {
        status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
      }
    }
    guard status == errSecSuccess else { throw TransitKeyError.keychain(status) }
  }

  private static func deleteItem(_ item: KeychainItem) throws {
    let status = SecItemDelete(try baseQuery(item) as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw TransitKeyError.keychain(status)
    }
  }

  // MARK: - Encoding

  /// A server's 65-byte uncompressed point (0x04 ‖ X ‖ Y); one off the curve is refused.
  private static func serverPublicKey(_ point: Data) throws -> P256.KeyAgreement.PublicKey {
    guard point.count == 65, point.first == 0x04 else { throw TransitKeyError.badServerPoint }
    return try P256.KeyAgreement.PublicKey(x963Representation: point)
  }

  private static func describe(_ error: Error) -> String {
    String(describing: error)
  }
}
