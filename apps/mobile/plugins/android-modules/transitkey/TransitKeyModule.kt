package net.juspay.xynespaces.transitkey

import android.content.pm.PackageManager
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Base64
import android.util.Log
import androidx.annotation.RequiresApi
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.DataInputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.math.BigInteger
import java.nio.ByteBuffer
import java.security.GeneralSecurityException
import java.security.InvalidKeyException
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.PublicKey
import java.security.UnrecoverableKeyException
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import java.util.concurrent.Executors
import javax.crypto.BadPaddingException
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * The transit keys on Android, ECDH P-256 keys that need no user authentication (so they never
 * prompt) and are per app, so each build flavor has its own. There is one key per scope (a
 * workspace id), created on first use and all deleted by clearScopedKeys, and one device key
 * that clearScopedKeys keeps. Every key on a phone is of one kind:
 *
 * - Keystore keys, on a phone whose secure hardware does key agreement (Android 12+ with
 *   KeyMint): each in StrongBox when that can make it, else the TEE. They cannot be exported and
 *   ECDH runs inside the Keystore; only the 32-byte shared secret comes out.
 * - Wrapped keys, on a phone without that (Android 11 and older, or no KeyMint): keys made in
 *   software, stored in no-backup app storage encrypted with an AES key of their own that lives
 *   in the Keystore. Each is decrypted only for each ECDH and is useless off this phone.
 *
 * Which kind is decided by what the phone has, never by a failure: a Keystore key that cannot be
 * made or used fails the call loudly (and is retried), it is never replaced by a wrapped key.
 */
class TransitKeyModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  init {
    val filesDir = reactContext.applicationContext.noBackupFilesDir
    // Legacy (binary without scoped transit keys): remove once those binaries are unsupported.
    deviceSlot = KeySlot(KEY_ALIAS, WRAPPING_KEY_ALIAS, File(filesDir, WRAPPED_KEY_FILE))
    scopedKeyDir = File(filesDir, SCOPED_KEY_DIR)
    hardwareAgreement = hasHardwareAgreement(reactContext.packageManager)
  }

  override fun getName(): String = NAME

  /** The device key's public key, as getScopedPublicKey gives it. */
  // Legacy (binary without scoped transit keys): remove once those binaries are unsupported.
  @ReactMethod
  fun getPublicKey(promise: Promise) {
    executor.execute {
      try {
        val key = checkedKey()
        val result = Arguments.createMap()
        result.putString("publicKey", base64(key.publicPoint))
        result.putString("storage", key.storage)
        promise.resolve(result)
      } catch (error: Throwable) {
        reject(promise, error)
      }
    }
  }

  /** ECDH with the device key, as deriveScopedSharedSecret does it. */
  // Legacy (binary without scoped transit keys): remove once those binaries are unsupported.
  @ReactMethod
  fun deriveSharedSecret(serverPoint: String, promise: Promise) {
    executor.execute {
      try {
        val point = Base64.decode(serverPoint, Base64.NO_WRAP)
        val serverKey = serverPublicKey(point)
        val secret = checkedKey().agree(serverKey)
        try {
          promise.resolve(base64(secret))
        } finally {
          secret.fill(0)
        }
      } catch (error: Throwable) {
        reject(promise, error)
      }
    }
  }

  /**
   * The key kept for `scope`, created on first use. Resolves `{ publicKey: base64 65-byte point,
   * storage }`, storage being "strongbox" | "tee" | "unknown_secure" (a Keystore key) or
   * "wrapped".
   */
  @ReactMethod
  fun getScopedPublicKey(scope: String, promise: Promise) {
    executor.execute {
      try {
        val key = scopedKey(scope)
        val result = Arguments.createMap()
        result.putString("publicKey", base64(key.publicPoint))
        result.putString("storage", key.storage)
        promise.resolve(result)
      } catch (error: Throwable) {
        // Throwable, not Exception: an Error must settle the promise too, not leave JS waiting.
        reject(promise, error)
      }
    }
  }

  /**
   * ECDH between the key kept for `scope` and a server's base64 uncompressed P-256 point;
   * resolves the base64 32-byte secret.
   */
  @ReactMethod
  fun deriveScopedSharedSecret(scope: String, serverPoint: String, promise: Promise) {
    executor.execute {
      try {
        val key = scopedKey(scope)
        val serverKey = serverPublicKey(Base64.decode(serverPoint, Base64.NO_WRAP))
        val secret = key.agree(serverKey)
        try {
          promise.resolve(base64(secret))
        } finally {
          secret.fill(0)
        }
      } catch (error: Throwable) {
        reject(promise, error)
      }
    }
  }

  /** Deletes every scoped key, with its wrapping key and file; the device key is kept. */
  @ReactMethod
  fun clearScopedKeys(promise: Promise) {
    executor.execute {
      try {
        clearScoped()
        promise.resolve(null)
      } catch (error: Throwable) {
        reject(promise, error)
      }
    }
  }

  /**
   * Decrypts a downloaded file container (@xyne/shared file-container.ts) into `destinationPath`,
   * replacing what is there only once every chunk is verified. JS reads the header; this gets
   * its length, the chunk size and the base64 AES key.
   */
  @ReactMethod
  fun decryptFile(
    containerPath: String,
    destinationPath: String,
    key: String,
    headerLength: Double,
    chunkSize: Double,
    promise: Promise,
  ) {
    fileExecutor.execute {
      try {
        decryptContainer(
          File(containerPath),
          File(destinationPath),
          SecretKeySpec(Base64.decode(key, Base64.NO_WRAP), "AES"),
          headerLength.toInt(),
          chunkSize.toInt(),
        )
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.reject("FILE_DECRYPT_ERROR", "Could not decrypt the file: ${error.message}", error)
      }
    }
  }

  /**
   * Encrypts a file for upload into a file container at `destinationPath`. JS makes the header
   * (base64) and deletes the container.
   */
  @ReactMethod
  fun encryptFile(
    sourcePath: String,
    destinationPath: String,
    key: String,
    header: String,
    chunkSize: Double,
    promise: Promise,
  ) {
    fileExecutor.execute {
      try {
        encryptContainer(
          File(sourcePath),
          File(destinationPath),
          SecretKeySpec(Base64.decode(key, Base64.NO_WRAP), "AES"),
          Base64.decode(header, Base64.NO_WRAP),
          chunkSize.toInt(),
        )
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.reject("FILE_ENCRYPT_ERROR", "Could not encrypt the file: ${error.message}", error)
      }
    }
  }

  /** Where one key is kept: its Keystore alias, or its file and the alias of its AES key. */
  private class KeySlot(
    val keyAlias: String,
    val wrappingKeyAlias: String,
    val wrappedKeyFile: File,
  )

  private interface TransitKey {
    /** 0x04 ‖ X ‖ Y. */
    val publicPoint: ByteArray
    val storage: String

    /** ECDH: the 32-byte X coordinate, big-endian, as WebCrypto and CryptoKit give it. */
    fun agree(serverKey: PublicKey): ByteArray
  }

  /** The key held by the Keystore, which runs the ECDH itself. */
  private class KeystoreKey(
    private val privateKey: PrivateKey,
    override val publicPoint: ByteArray,
    override val storage: String,
  ) : TransitKey {
    override fun agree(serverKey: PublicKey): ByteArray =
      KeyAgreement.getInstance("ECDH", KEYSTORE_PROVIDER).run {
        init(privateKey)
        doPhase(serverKey, true)
        generateSecret()
      }
  }

  /** A software key stored encrypted under the Keystore's AES key, decrypted for each ECDH. */
  private class WrappedKey(
    override val publicPoint: ByteArray,
    private val iv: ByteArray,
    private val ciphertext: ByteArray,
    private val wrappingKeyAlias: String,
  ) : TransitKey {
    override val storage = "wrapped"

    override fun agree(serverKey: PublicKey): ByteArray {
      val cipher = Cipher.getInstance(AES_GCM)
      cipher.init(
        Cipher.DECRYPT_MODE,
        wrappingKey(wrappingKeyAlias),
        GCMParameterSpec(GCM_TAG_BITS, iv),
      )
      // The public point is authenticated with the private key, so neither can be swapped.
      cipher.updateAAD(publicPoint)
      val encoded = cipher.doFinal(ciphertext)
      val privateKey = try {
        KeyFactory.getInstance(KeyProperties.KEY_ALGORITHM_EC)
          .generatePrivate(PKCS8EncodedKeySpec(encoded))
      } finally {
        encoded.fill(0)
      }
      return KeyAgreement.getInstance("ECDH").run {
        init(privateKey)
        doPhase(serverKey, true)
        generateSecret()
      }
    }
  }

  /** A stored wrapped key that cannot be parsed. */
  private class CorruptKeyFile : GeneralSecurityException("Stored transit key file is corrupt")

  private class SelfCheckFailed :
    GeneralSecurityException("Transit key agreement self-check failed")

  /** The Keystore made a software key on a phone whose secure hardware does key agreement. */
  private class NotHardwareBacked :
    GeneralSecurityException("The Keystore made a software key, not one in secure hardware")

  companion object {
    const val NAME = "LotusTransitKey"
    private const val TAG = "TransitKey"
    private const val ERROR_CODE = "TRANSIT_KEY_ERROR"
    private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
    // Legacy (binary without scoped transit keys): remove once those binaries are unsupported.
    private const val KEY_ALIAS = "xyne_transit_key"
    // Legacy (binary without scoped transit keys): remove once those binaries are unsupported.
    private const val WRAPPING_KEY_ALIAS = "xyne_transit_wrapping_key"
    // Legacy (binary without scoped transit keys): remove once those binaries are unsupported.
    private const val WRAPPED_KEY_FILE = "transit-key.bin"

    /**
     * A scoped key's alias is the prefix and the scope, its AES key's the other prefix and the
     * scope, and its file `<scope>.bin` in its own directory: clearScopedKeys finds them all by
     * prefix and directory. A scope has no ".", so no two scopes' names meet.
     */
    private const val SCOPED_KEY_PREFIX = "xyne_transit_scoped_key."
    private const val SCOPED_WRAPPING_KEY_PREFIX = "xyne_transit_scoped_wrapping_key."
    private const val SCOPED_KEY_DIR = "transit-keys"

    /** A workspace id, as JS checks it; nothing else becomes part of an alias or file name. */
    private val SCOPE = Regex("[A-Za-z0-9_-]{1,48}")

    private const val WRAPPED_KEY_VERSION: Byte = 1
    private const val AES_GCM = "AES/GCM/NoPadding"
    private const val GCM_IV_LEN = 12
    private const val GCM_TAG_BITS = 128
    private const val COORD_LEN = 32
    private const val POINT_LEN = 1 + 2 * COORD_LEN

    /** Apart from the keys' executor, so a large file does not hold up a key. */
    private val fileExecutor = Executors.newFixedThreadPool(2)

    /** index u32 BE | last u8, which follow the header in a chunk's AAD. */
    private fun chunkPosition(index: Int, last: Boolean): ByteArray =
      ByteBuffer.allocate(5).putInt(index).put(if (last) 1 else 0).array()

    /** One chunk in memory at a time. An empty file is one empty chunk. */
    private fun encryptContainer(
      source: File,
      destination: File,
      key: SecretKey,
      header: ByteArray,
      chunkSize: Int,
    ) {
      DataInputStream(source.inputStream().buffered()).use { input ->
        FileOutputStream(destination).use { output ->
          output.write(header)
          var remaining = source.length()
          var index = 0
          do {
            val plain = ByteArray(minOf(remaining, chunkSize.toLong()).toInt()).also(input::readFully)
            remaining -= plain.size
            // A new cipher makes its own random iv.
            val cipher = Cipher.getInstance(AES_GCM)
            cipher.init(Cipher.ENCRYPT_MODE, key)
            check(cipher.iv.size == GCM_IV_LEN)
            cipher.updateAAD(header)
            cipher.updateAAD(chunkPosition(index, last = remaining == 0L))
            // iv (12) | ciphertext | tag (16)
            output.write(cipher.iv)
            output.write(cipher.doFinal(plain))
            index += 1
          } while (remaining > 0)
        }
      }
    }

    /** One chunk in memory at a time, so a long recording does not have to fit. */
    private fun decryptContainer(
      source: File,
      destination: File,
      key: SecretKey,
      headerLength: Int,
      chunkSize: Int,
    ) {
      val part = File("${destination.path}.part")
      try {
        DataInputStream(source.inputStream().buffered()).use { input ->
          FileOutputStream(part).use { output ->
            val header = ByteArray(headerLength).also(input::readFully)
            var remaining = source.length() - headerLength
            var index = 0
            do {
              // iv (12) | ciphertext | tag (16)
              val record = ByteArray(minOf(remaining, chunkSize + 28L).toInt()).also(input::readFully)
              remaining -= record.size
              val cipher = Cipher.getInstance(AES_GCM)
              cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, record, 0, 12))
              cipher.updateAAD(header)
              cipher.updateAAD(chunkPosition(index, last = remaining == 0L))
              output.write(cipher.doFinal(record, 12, record.size - 12))
              index += 1
            } while (remaining > 0)
          }
        }
        if (!part.renameTo(destination)) throw IOException("Could not save the decrypted file")
      } finally {
        part.delete()
      }
    }

    /** DER header of a P-256 SubjectPublicKeyInfo; the 65-byte uncompressed point follows. */
    private val P256_SPKI_PREFIX = byteArrayOf(
      0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86.toByte(), 0x48, 0xce.toByte(), 0x3d, 0x02,
      0x01, 0x06, 0x08, 0x2a, 0x86.toByte(), 0x48, 0xce.toByte(), 0x3d, 0x03, 0x01, 0x07, 0x03,
      0x42, 0x00,
    )

    /** One thread for every key call, so two calls never create the key twice. */
    private val executor = Executors.newSingleThreadExecutor()

    /** The device key, checked once per process; shared by every module instance (JS reloads). */
    // Legacy (binary without scoped transit keys): remove once those binaries are unsupported.
    @Volatile private var cached: TransitKey? = null

    /** Scoped keys checked this process, by scope; used only on the executor. */
    private val scopedCached = HashMap<String, TransitKey>()

    // Legacy (binary without scoped transit keys): remove once those binaries are unsupported.
    private lateinit var deviceSlot: KeySlot

    private lateinit var scopedKeyDir: File

    /** Whether this phone's secure hardware does key agreement; set when the module loads. */
    @Volatile private var hardwareAgreement = false

    /**
     * Android 12+ with KeyMint 1.0 or newer (feature version 100), the first Keystore HAL with key
     * agreement. A phone upgraded to Android 12 that kept Keymaster (version 41 and below) has
     * none, nor does one whose Keystore has no secure hardware at all.
     */
    private fun hasHardwareAgreement(packageManager: PackageManager): Boolean =
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
        packageManager.hasSystemFeature(PackageManager.FEATURE_HARDWARE_KEYSTORE, 100)

    /** Rejections name the phone's kind of store, "keystore" or "wrapped", ahead of the reason. */
    private fun reject(promise: Promise, error: Throwable) {
      val storage = if (hardwareAgreement) "keystore" else "wrapped"
      val reason = error.message ?: error.javaClass.simpleName
      Log.e(TAG, "No transit key from the $storage store", error)
      promise.reject(ERROR_CODE, "$storage: $reason", error)
    }

    // Legacy (binary without scoped transit keys): remove once those binaries are unsupported.
    private fun checkedKey(): TransitKey {
      cached?.let { return it }
      val key = selectKey(deviceSlot)
      cached = key
      return key
    }

    private fun scopedKey(scope: String): TransitKey {
      require(SCOPE.matches(scope)) { "scope must be 1 to 48 letters, digits, - or _" }
      scopedCached[scope]?.let { return it }
      val key = selectKey(
        KeySlot(
          keyAlias = SCOPED_KEY_PREFIX + scope,
          wrappingKeyAlias = SCOPED_WRAPPING_KEY_PREFIX + scope,
          wrappedKeyFile = File(scopedKeyDir, "$scope.bin"),
        )
      )
      scopedCached[scope] = key
      return key
    }

    /**
     * Deletes every scoped Keystore entry (the keys, and the AES keys without which their files
     * cannot be read), then the files. Each deletion is tried; the first failure is thrown after.
     */
    private fun clearScoped() {
      scopedCached.clear()
      var failure: Exception? = null
      val store = keyStore()
      for (alias in store.aliases().toList()) {
        if (!alias.startsWith(SCOPED_KEY_PREFIX) && !alias.startsWith(SCOPED_WRAPPING_KEY_PREFIX)) {
          continue
        }
        try {
          store.deleteEntry(alias)
        } catch (error: Exception) {
          if (failure == null) failure = error
        }
      }
      for (file in scopedKeyDir.listFiles().orEmpty()) {
        if (!file.delete() && file.exists() && failure == null) {
          failure = IllegalStateException("Cannot delete a stored transit key")
        }
      }
      failure?.let { throw it }
    }

    /**
     * The phone's kind of store, for one key. Any failure other than the stored key being broken
     * fails this call with nothing cached, so the next call retries the same store.
     * - Hardware key agreement: the stored Keystore key, else (none yet, or a broken one now
     *   deleted) a new one. A new one that cannot be made fails the call.
     * - Otherwise: the wrapped key.
     */
    private fun selectKey(slot: KeySlot): TransitKey {
      // The SDK check is implied by hardwareAgreement; it is here for the API level lint.
      if (!hardwareAgreement || Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
        return wrappedKey(slot)
      }
      storedKeystoreKeyChecked(slot)?.let { return it }
      return try {
        newKeystoreKey(slot)
      } catch (error: Exception) {
        // A half-made key would otherwise be found, and fail, on every later launch.
        runCatching { keyStore().deleteEntry(slot.keyAlias) }
        throw error
      }
    }

    /** The key failed itself (invalidated, unreadable or wrong), not the Keystore around it. */
    private fun isKeyFailure(error: Exception): Boolean =
      error is InvalidKeyException || error is UnrecoverableKeyException ||
        error is BadPaddingException || error is CorruptKeyFile || error is SelfCheckFailed

    /**
     * Runs ECDH once with a throwaway software key and checks both sides agree, so a key that
     * cannot do key agreement (or a Keystore that gets it wrong) is caught here, not by the
     * server.
     */
    private fun selfChecked(key: TransitKey): TransitKey {
      val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC)
      generator.initialize(ECGenParameterSpec("secp256r1"))
      val probe = generator.generateKeyPair()
      val ours = key.agree(probe.public)
      val theirs = KeyAgreement.getInstance("ECDH").run {
        init(probe.private)
        doPhase(serverPublicKey(key.publicPoint), true)
        generateSecret()
      }
      val matches = ours.contentEquals(theirs)
      ours.fill(0)
      theirs.fill(0)
      if (!matches) throw SelfCheckFailed()
      return key
    }

    private fun keyStore(): KeyStore = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }

    // Keystore key (hardware key agreement)

    /**
     * The stored Keystore key once it passes the self-check; null when there is none, or when it
     * is broken (it is then deleted). Any other failure is thrown and the key is left alone, so
     * a passing error never replaces it.
     */
    @RequiresApi(Build.VERSION_CODES.S)
    private fun storedKeystoreKeyChecked(slot: KeySlot): TransitKey? {
      val stored = storedKeystoreKey(slot) ?: return null
      return try {
        selfChecked(stored)
      } catch (error: Exception) {
        if (!isKeyFailure(error)) throw error
        Log.w(TAG, "Stored transit key is unusable; replacing it", error)
        keyStore().deleteEntry(slot.keyAlias)
        null
      }
    }

    @RequiresApi(Build.VERSION_CODES.S)
    private fun storedKeystoreKey(slot: KeySlot): TransitKey? {
      val entry =
        keyStore().getEntry(slot.keyAlias, null) as? KeyStore.PrivateKeyEntry ?: return null
      return keystoreKey(entry.privateKey, entry.certificate.publicKey)
    }

    /**
     * A new key in StrongBox, else the TEE: some StrongBox chips cannot do key agreement, and
     * some have no room for another key.
     */
    @RequiresApi(Build.VERSION_CODES.S)
    private fun newKeystoreKey(slot: KeySlot): TransitKey {
      try {
        return selfChecked(generateKeystoreKey(slot, strongBox = true))
      } catch (error: Exception) {
        if (error !is StrongBoxUnavailableException) {
          Log.i(TAG, "StrongBox key unavailable; using the TEE", error)
        }
        keyStore().deleteEntry(slot.keyAlias)
      }
      return selfChecked(generateKeystoreKey(slot, strongBox = false))
    }

    @RequiresApi(Build.VERSION_CODES.S)
    private fun generateKeystoreKey(slot: KeySlot, strongBox: Boolean): TransitKey {
      val generator =
        KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE_PROVIDER)
      generator.initialize(
        KeyGenParameterSpec.Builder(slot.keyAlias, KeyProperties.PURPOSE_AGREE_KEY)
          .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
          .setIsStrongBoxBacked(strongBox)
          .build()
      )
      val pair = generator.generateKeyPair()
      return keystoreKey(pair.private, pair.public)
    }

    @RequiresApi(Build.VERSION_CODES.S)
    private fun keystoreKey(privateKey: PrivateKey, publicKey: PublicKey): TransitKey {
      val info = KeyFactory.getInstance(privateKey.algorithm, KEYSTORE_PROVIDER)
        .getKeySpec(privateKey, KeyInfo::class.java)
      val storage = when (info.securityLevel) {
        KeyProperties.SECURITY_LEVEL_STRONGBOX -> "strongbox"
        KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT -> "tee"
        // Secure hardware whose kind the Keystore does not say.
        KeyProperties.SECURITY_LEVEL_UNKNOWN_SECURE -> "unknown_secure"
        else -> throw NotHardwareBacked()
      }
      return KeystoreKey(privateKey, uncompressedPoint(publicKey as ECPublicKey), storage)
    }

    // Wrapped key (no hardware key agreement)

    private fun wrappedKey(slot: KeySlot): TransitKey {
      val stored = try {
        readWrappedKey(slot)
      } catch (error: CorruptKeyFile) {
        Log.w(TAG, "Stored transit key file is corrupt; creating a new one", error)
        deleteWrappedKey(slot)
        null
      }
      if (stored != null) {
        try {
          return selfChecked(stored)
        } catch (error: Exception) {
          if (!isKeyFailure(error)) throw error
          Log.w(TAG, "Stored transit key is unusable; creating a new one", error)
          deleteWrappedKey(slot)
        }
      }
      return selfChecked(createWrappedKey(slot))
    }

    /** File: version (1) ‖ public point (65) ‖ IV (12) ‖ AES-GCM ciphertext of the PKCS#8. */
    private fun readWrappedKey(slot: KeySlot): WrappedKey? {
      if (!slot.wrappedKeyFile.exists()) return null
      val bytes = slot.wrappedKeyFile.readBytes()
      val header = 1 + POINT_LEN + GCM_IV_LEN
      if (bytes.size <= header || bytes[0] != WRAPPED_KEY_VERSION) throw CorruptKeyFile()
      return WrappedKey(
        publicPoint = bytes.copyOfRange(1, 1 + POINT_LEN),
        iv = bytes.copyOfRange(1 + POINT_LEN, header),
        ciphertext = bytes.copyOfRange(header, bytes.size),
        wrappingKeyAlias = slot.wrappingKeyAlias,
      )
    }

    private fun createWrappedKey(slot: KeySlot): WrappedKey {
      val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC)
      generator.initialize(ECGenParameterSpec("secp256r1"))
      val pair = generator.generateKeyPair()
      val point = uncompressedPoint(pair.public as ECPublicKey)

      val cipher = Cipher.getInstance(AES_GCM)
      // The Keystore picks a fresh random IV for every encryption.
      cipher.init(Cipher.ENCRYPT_MODE, wrappingKey(slot.wrappingKeyAlias))
      cipher.updateAAD(point)
      val encoded = pair.private.encoded
      val ciphertext = try {
        cipher.doFinal(encoded)
      } finally {
        encoded.fill(0)
      }
      val key = WrappedKey(point, cipher.iv, ciphertext, slot.wrappingKeyAlias)

      // Written whole and synced to disk, then renamed, so neither a crash nor a power loss
      // leaves a short key file behind.
      val file = slot.wrappedKeyFile
      val directory = file.parentFile ?: throw IllegalStateException("Cannot store the transit key")
      if (!directory.isDirectory && !directory.mkdirs()) {
        throw IllegalStateException("Cannot store the transit key")
      }
      val temp = File(directory, "${file.name}.tmp")
      FileOutputStream(temp).use { out ->
        out.write(byteArrayOf(WRAPPED_KEY_VERSION) + point + cipher.iv + ciphertext)
        out.fd.sync()
      }
      if (!temp.renameTo(file)) {
        temp.delete()
        throw IllegalStateException("Cannot store the transit key")
      }
      return key
    }

    private fun deleteWrappedKey(slot: KeySlot) {
      slot.wrappedKeyFile.delete()
      keyStore().deleteEntry(slot.wrappingKeyAlias)
    }

    /** The Keystore AES-256-GCM key that encrypts one stored key; created on first use. */
    private fun wrappingKey(alias: String): SecretKey {
      (keyStore().getKey(alias, null) as? SecretKey)?.let { return it }
      val generator =
        KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
      generator.init(
        KeyGenParameterSpec.Builder(
          alias,
          KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
          .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
          .setKeySize(256)
          .build()
      )
      return generator.generateKey()
    }

    // Encoding

    /** A server's 65-byte uncompressed point (0x04 ‖ X ‖ Y); one off the curve is refused. */
    private fun serverPublicKey(point: ByteArray): PublicKey {
      require(point.size == POINT_LEN && point[0] == 0x04.toByte()) {
        "serverPoint must be a 65-byte uncompressed P-256 point"
      }
      return KeyFactory.getInstance(KeyProperties.KEY_ALGORITHM_EC)
        .generatePublic(X509EncodedKeySpec(P256_SPKI_PREFIX + point))
    }

    private fun uncompressedPoint(key: ECPublicKey): ByteArray =
      byteArrayOf(0x04) + coordinate(key.w.affineX) + coordinate(key.w.affineY)

    /** A coordinate as exactly 32 big-endian bytes (BigInteger adds or drops leading zeros). */
    private fun coordinate(value: BigInteger): ByteArray {
      val bytes = value.toByteArray()
      return when {
        bytes.size == COORD_LEN -> bytes
        bytes.size > COORD_LEN -> bytes.copyOfRange(bytes.size - COORD_LEN, bytes.size)
        else -> ByteArray(COORD_LEN - bytes.size) + bytes
      }
    }

    private fun base64(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.NO_WRAP)
  }
}
