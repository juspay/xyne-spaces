import {
  open,
  isSQLCipher,
  IOS_LIBRARY_PATH,
  ANDROID_DATABASE_PATH,
} from '@op-engineering/op-sqlite';
import { File } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { chatDbKey } from './key';
import type { ChatDriver } from './open';

const location = (): string =>
  (Platform.OS === 'ios' ? IOS_LIBRARY_PATH : ANDROID_DATABASE_PATH).replace(/\/$/, '');
const file = (name: string): File => new File(`file://${location()}/${name}`);

export const nativeDriver: ChatDriver = {
  key: (ownerId, fileName) => {
    // Without SQLCipher the key is silently ignored and the file would be plaintext.
    if (!isSQLCipher()) throw new Error('Chat database needs a SQLCipher native build');
    const options = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
    return chatDbKey(ownerId, {
      // Sync keychain access: the async API waits behind the busy JS thread at startup (~5 s).
      get: name => Promise.resolve(SecureStore.getItem(name, options)),
      set: (name, value) => Promise.resolve(SecureStore.setItem(name, value, options)),
      random: () => crypto.getRandomValues(new Uint8Array(32)),
      fileExists: () => file(fileName).exists,
    });
  },
  open: (name, key) => {
    const db = open({ name, location: location(), encryptionKey: `x'${key}'` });
    return {
      exec: async (sql, params) => (await db.execute(sql, params as never)).rows as never,
      execSync: (sql, params) => db.executeSync(sql, params as never).rows as never,
      close: () => db.close(),
    };
  },
  exists: name => file(name).exists,
  remove: name => {
    for (const suffix of ['', '-wal', '-shm']) {
      const f = file(name + suffix);
      if (f.exists) f.delete();
    }
  },
};
