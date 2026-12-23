//
//  TransitKeyModule.m
//  Lotus
//
//  React Native bridge for TransitKeyModule (LotusTransitKey)
//

#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(LotusTransitKey, NSObject)

// Legacy (binary without scoped transit keys): remove once those binaries are unsupported.
RCT_EXTERN_METHOD(getPublicKey:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

// Legacy (binary without scoped transit keys): remove once those binaries are unsupported.
RCT_EXTERN_METHOD(deriveSharedSecret:(NSString *)serverPoint
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(getScopedPublicKey:(NSString *)scope
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(deriveScopedSharedSecret:(NSString *)scope
                  serverPoint:(NSString *)serverPoint
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(clearScopedKeys:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(decryptFile:(NSString *)containerPath
                  destinationPath:(NSString *)destinationPath
                  key:(NSString *)key
                  headerLength:(double)headerLength
                  chunkSize:(double)chunkSize
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(encryptFile:(NSString *)sourcePath
                  destinationPath:(NSString *)destinationPath
                  key:(NSString *)key
                  header:(NSString *)header
                  chunkSize:(double)chunkSize
                  resolve:(RCTPromiseResolveBlock)resolve
                  reject:(RCTPromiseRejectBlock)reject)

@end
