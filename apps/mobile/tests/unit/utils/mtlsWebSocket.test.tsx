import { afterAll, beforeEach, describe, expect, it, jest } from '@jest/globals';

const OWN_SERVER = 'wss://own.example.test/zero/sync';
const OTHER_SERVER = 'wss://other.example.test/socket';

jest.mock('@/src/utils/mtlsTransportPolicy', () => ({
  isProtectedSecureWebSocketHost: (url: string) => url.startsWith('wss://own.example.test'),
}));
jest.mock('@/src/utils/apiCookieHeader', () => ({
  buildApiCookieHeader: async () => '',
  mergeCookieHeader: () => '',
}));
jest.mock('@/src/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    addBreadcrumb: jest.fn(),
    flushLogs: jest.fn(),
  },
}));

const realWebSocket = globalThis.WebSocket;
const plainSocket = jest.fn();

function install(nativeModule: object | undefined): void {
  jest.resetModules();
  const { NativeModules } = require('react-native') as typeof import('react-native');
  NativeModules['MtlsSocketModule'] = nativeModule;
  globalThis.WebSocket = plainSocket as unknown as typeof WebSocket;
  const { installMtlsWebSocketInterceptor } =
    require('@/src/utils/mtlsWebSocket') as typeof import('@/src/utils/mtlsWebSocket');
  installMtlsWebSocketInterceptor();
}

describe('installMtlsWebSocketInterceptor', () => {
  beforeEach(() => {
    plainSocket.mockClear();
  });
  afterAll(() => {
    globalThis.WebSocket = realWebSocket;
  });

  it('refuses our own server when the native module is missing', () => {
    install(undefined);
    expect(() => new WebSocket(OWN_SERVER)).toThrow('MtlsSocketModule is not available');
    expect(plainSocket).not.toHaveBeenCalled();
  });

  it('still opens other servers when the native module is missing', () => {
    install(undefined);
    expect(() => new WebSocket(OTHER_SERVER)).not.toThrow();
    expect(plainSocket).toHaveBeenCalledTimes(1);
  });

  it('opens our own server through the native module when it is there', async () => {
    const connect = jest.fn<(...args: unknown[]) => Promise<number>>().mockResolvedValue(1);
    install({
      connect,
      send: jest.fn(),
      close: jest.fn(),
      addListener: jest.fn(),
      removeListeners: jest.fn(),
    });
    new WebSocket(OWN_SERVER);
    await new Promise(resolve => setImmediate(resolve));
    expect(connect).toHaveBeenCalledWith(OWN_SERVER, [], null);
    expect(plainSocket).not.toHaveBeenCalled();
  });
});
