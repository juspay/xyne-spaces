#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

FOUNDATION_EXPORT NSString * _Nullable NotificationCacheGetString(
  NSString *appGroupId,
  NSString *mmapId,
  NSString *key
);

FOUNDATION_EXPORT BOOL NotificationCacheSetString(
  NSString *appGroupId,
  NSString *mmapId,
  NSString *key,
  NSString *value
);

FOUNDATION_EXPORT NSArray<NSString *> *NotificationCacheAllKeys(
  NSString *appGroupId,
  NSString *mmapId
);

FOUNDATION_EXPORT BOOL NotificationCacheDeleteKey(
  NSString *appGroupId,
  NSString *mmapId,
  NSString *key
);

/**
 * The same, on a store encrypted with AES-256 under `cryptKey`, as react-native-mmkv opens one with
 * `encryptionType: 'AES-256'`. Nil / NO when the store cannot be opened.
 */
FOUNDATION_EXPORT NSString * _Nullable NotificationSecureCacheGetString(
  NSString *appGroupId,
  NSString *mmapId,
  NSString *cryptKey,
  NSString *key
);

FOUNDATION_EXPORT BOOL NotificationSecureCacheSetString(
  NSString *appGroupId,
  NSString *mmapId,
  NSString *cryptKey,
  NSString *key,
  NSString *value
);

FOUNDATION_EXPORT BOOL NotificationSecureCacheDeleteKey(
  NSString *appGroupId,
  NSString *mmapId,
  NSString *cryptKey,
  NSString *key
);

NS_ASSUME_NONNULL_END
