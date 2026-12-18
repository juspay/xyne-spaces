export interface ILogger {
  debug(message: string, ...args: any[]): void;
  info(message: string, ...args: any[]): void;
  warn(message: string, ...args: any[]): void;
  error(message: string | Error, ...args: any[]): void;
  child(metadata: Record<string, any>): ILogger;
}

export interface VespaConfig {
  vespaMaxRetryAttempts: number;
  vespaRetryDelay: number;
  vespaBaseHost: string;
  page: number;
  isDebugMode: boolean;
  userQueryUpdateInterval: number;
  namespace: string;
  cluster: string;
  productionServerUrl: string;
  apiKey: string;
  feedEndpoint: string;
  queryEndpoint: string;
}

export interface VespaDependencies {
  logger: ILogger;
  config: VespaConfig;
}

export function createDefaultConfig(overrides: Partial<VespaConfig> = {}): VespaConfig {
  return {
    vespaMaxRetryAttempts: 3,
    vespaRetryDelay: 1000,
    vespaBaseHost: 'localhost',
    page: 10,
    isDebugMode: false,
    userQueryUpdateInterval: 60 * 1000,
    namespace: 'namespace',
    cluster: 'my_content',
    productionServerUrl: '',
    apiKey: '',
    feedEndpoint: 'http://0.0.0.0:8080',
    queryEndpoint: 'http://0.0.0.0:8081',
    ...overrides,
  };
}
