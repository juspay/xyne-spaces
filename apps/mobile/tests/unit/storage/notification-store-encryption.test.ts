import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';

/**
 * On iPhone the notification extension and the app share the message texts and SOS alerts kept
 * for notifications. They live in an encrypted store both open with one key from their shared
 * Keychain group: the app makes it (instances.ts, expo-secure-store), the extension only reads it
 * (NotificationStoreKeychain). The two halves are in different languages, so this checks that they
 * agree, and that the extension never falls back to the plain store. Read from source: neither
 * half runs in a logic test.
 */
const read = (path: string): string => readFileSync(resolve(process.cwd(), path), 'utf8');
const INSTANCES = read('src/storage/mmkv/instances.ts');
const KEYCHAIN = read('plugins/ios-modules/SharedAuthTokenKeychain.swift');
const SERVICE = read('plugins/notification-service/NotificationService.swift');
const WRITER = read('plugins/notification-service/NotificationCacheWriter.mm');
const APP_CONFIG = read('app.config.js');
const PLUGIN = read('plugins/withSharedAuthTokenIOS.cjs');
const SECURE_STORE = readFileSync(
  resolve(
    dirname(createRequire(import.meta.url).resolve('expo-secure-store/package.json')),
    'ios/SecureStoreModule.swift',
  ),
  'utf8',
);

const jsString = (name: string): string =>
  INSTANCES.match(new RegExp(`const ${name} = '([^']+)'`))?.[1] ?? '';
const swiftKeychain = KEYCHAIN.slice(KEYCHAIN.indexOf('enum NotificationStoreKeychain'));

describe('iPhone notification store encryption', () => {
  it('opens the same store on both sides', () => {
    const id = jsString('NOTIFICATION_MMKV_ID');
    assert.equal(id, 'lotus-notifications');
    assert.match(
      INSTANCES,
      /const encryptedIdOf = \(id: string\): string => `\$\{id\}-encrypted`;/,
    );
    assert.match(SERVICE, new RegExp(`static let notificationMmkvId = "${id}-encrypted"`));
  });

  it('encrypts it the same way on both sides: AES-256, multi-process', () => {
    const open = INSTANCES.slice(INSTANCES.indexOf('function openNotificationStore'));
    assert.match(
      open,
      /id: encryptedIdOf\(NOTIFICATION_MMKV_ID\),\n\s*mode: 'multi-process',\n\s*encryptionKey: key,\n\s*encryptionType: 'AES-256',/,
    );
    const storage = WRITER.slice(
      WRITER.indexOf('static mmkv::MMKV *NotificationSecureCacheStorage'),
    );
    assert.match(storage, /config\.mode = mmkv::MMKV_MULTI_PROCESS;/);
    assert.match(storage, /config\.aes256 = true;/);
    assert.match(storage, /config\.cryptKey = &key;/);
  });

  it('reads the key the extension needs where the app saves it', () => {
    const service = jsString('NOTIFICATION_KEYCHAIN_SERVICE');
    const account = jsString('NOTIFICATION_STORE_KEY');
    assert.ok(service && account);
    // expo-secure-store appends ":no-auth" to the service and saves the name as UTF-8 data.
    assert.match(
      SECURE_STORE,
      /service\.append\(":\\\(requireAuthentication \? "auth" : "no-auth"\)"\)/,
    );
    assert.match(SECURE_STORE, /let encodedKey = Data\(key\.utf8\)/);
    assert.match(SECURE_STORE, /kSecAttrAccount as String: encodedKey/);
    assert.match(
      swiftKeychain,
      new RegExp(`service = "${service.replaceAll('.', '\\.')}:no-auth"`),
    );
    assert.match(swiftKeychain, new RegExp(`account = Data\\("${account}"\\.utf8\\)`));
    // Readable while locked after the first unlock, as the extension runs then.
    assert.match(
      INSTANCES,
      /keychainAccessible: SecureStore\.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,\n\s*\};\n\}/,
    );
    assert.doesNotMatch(
      swiftKeychain,
      /SecItemAdd|SecItemUpdate/,
      'the extension never makes a key',
    );
  });

  it('uses the Keychain group the app and the extension share', () => {
    assert.match(swiftKeychain, /accessGroup = "__KEYCHAIN_ACCESS_GROUP__"/);
    assert.match(
      PLUGIN,
      /return `\$\{appleTeamId\(config\)\}\.\$\{variant\.iosBundleIdentifier\}`;/,
    );
    assert.match(
      APP_CONFIG,
      /lotusKeychainAccessGroup: `\$\{APPLE_TEAM_ID\}\.\$\{v\.iosBundleIdentifier\}`,/,
    );
    assert.match(APP_CONFIG, /appleTeamId: APPLE_TEAM_ID,/);
    assert.match(INSTANCES, /extra\?\.\['lotusKeychainAccessGroup'\]/);
  });

  it('keeps message texts and SOS alerts only encrypted in the extension', () => {
    for (const name of [
      'private func loadNotificationV3Group',
      'private func writeNotificationV3Group',
      'private func readPersistedSosAlerts',
    ]) {
      const start = SERVICE.indexOf(name);
      assert.ok(start >= 0, name);
      const body = SERVICE.slice(start, SERVICE.indexOf('\n    }\n', start));
      assert.match(body, /NotificationStoreString\(/, name);
      assert.doesNotMatch(body, /NotificationCacheSetString|NotificationCacheGetString/, name);
    }
    const sos = SERVICE.slice(
      SERVICE.indexOf(
        'guard let cryptKey = NotificationStoreKeychain.readKey() else {\n            // Never kept unencrypted. The alert',
      ),
    );
    assert.match(
      sos.slice(0, 1600),
      /writeNotificationStoreString\(json, forKey: key, cryptKey: cryptKey\)/,
    );
    const write = SERVICE.slice(SERVICE.indexOf('private func writeNotificationStoreString'));
    assert.match(write.slice(0, 600), /NotificationSecureCacheSetString\(/);
    assert.doesNotMatch(write.slice(0, 600), /NotificationCacheSetString/);
    assert.equal(
      (SERVICE.match(/guard let cryptKey = NotificationStoreKeychain\.readKey\(\) else \{/g) ?? [])
        .length,
      2,
    );
  });

  it('never falls back to the plain shared store in the app', () => {
    const open = INSTANCES.slice(
      INSTANCES.indexOf('function openNotificationStore'),
      INSTANCES.indexOf('const notificationStore = openNotificationStore();'),
    );
    // The plain handoff store only off iPhone, where it is encrypted itself.
    assert.equal((open.match(/handoffMmkv|HANDOFF_MMKV_ID/g) ?? []).length, 1);
    assert.match(
      open,
      /if \(Platform\.OS !== 'ios'\) return \{ store: handoffMmkv, shared: false \};/,
    );
    assert.match(open, /const id = `\$\{NOTIFICATION_MMKV_ID\}-temporary`;/);
  });
});
