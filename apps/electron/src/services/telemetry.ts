/**
 * OpenTelemetry Telemetry Initialization
 *
 * Initializes the OpenTelemetry SDK for metrics collection and export.
 * Metrics are sent to the OTel Collector via OTLP/HTTP protocol.
 */

import {
  MeterProvider,
  PeriodicExportingMetricReader,
  type PushMetricExporter,
} from '@opentelemetry/sdk-metrics';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME, SEMRESATTRS_SERVICE_INSTANCE_ID } from '@opentelemetry/semantic-conventions';
import { metrics } from '@opentelemetry/api';
import { Logger } from './logger/Logger';
import { EnrollmentEvent } from './logger/enrollment-events';
import { config } from '../app/config';
import Store from 'electron-store';

// local storage service instance id
const store = new Store<{deviceId: string}>({});
const preProdEnabled = store.get(config.preProdKey, false) as boolean;

// OpenTelemetry Configuration
const metricsEndpoint = (): string =>
  config.UNPROTECTED_URL ? `${config.UNPROTECTED_URL}/godel/v1/metrics` : '';
export const OTEL_SERVICE_NAME = preProdEnabled ? 'xyne-spaces-desktop-preprod' : 'xyne-spaces-desktop';
export const OTEL_EXPORT_INTERVAL_MS = 10000; // Default: 10 seconds

// Track the meter provider instance for cleanup
let meterProviderInstance: MeterProvider | null = null;

/**
 * Exports to the collector of the organization in use: a new OTLP exporter whenever that
 * endpoint changes, and nothing while no organization is chosen.
 */
class OrgMetricExporter implements PushMetricExporter {
  private url = '';
  private exporter: OTLPMetricExporter | null = null;

  private current(): OTLPMetricExporter | null {
    const url = metricsEndpoint();
    if (url !== this.url) {
      void this.exporter?.shutdown().catch(() => undefined);
      this.exporter = url ? new OTLPMetricExporter({ url, timeoutMillis: 10000 }) : null;
      this.url = url;
    }
    return this.exporter;
  }

  export(...[metrics, resultCallback]: Parameters<PushMetricExporter['export']>): void {
    const exporter = this.current();
    if (!exporter) {
      resultCallback({ code: 0 });
      return;
    }
    exporter.export(metrics, resultCallback);
  }

  forceFlush(): Promise<void> {
    return this.exporter?.forceFlush() ?? Promise.resolve();
  }

  shutdown(): Promise<void> {
    return this.exporter?.shutdown() ?? Promise.resolve();
  }
}

/**
 * Initialize OpenTelemetry metrics provider
 * Should be called once at application startup
 */
export function initializeTelemetry(): void {
  if (!config.enableOtelMetrics) {
    Logger.info(EnrollmentEvent.OTEL_INIT_SKIPPED);
    return;
  }

  try {
    // Create resource with service identification
    const resource = resourceFromAttributes({
      [ATTR_SERVICE_NAME]: OTEL_SERVICE_NAME,
      [SEMRESATTRS_SERVICE_INSTANCE_ID]: getOrGenerateDeviceId(),
    });

    const metricExporter = new OrgMetricExporter();

    // Create meter provider with periodic export
    meterProviderInstance = new MeterProvider({
      resource: resource,
      readers: [
        new PeriodicExportingMetricReader({
          exporter: metricExporter,
          exportIntervalMillis: OTEL_EXPORT_INTERVAL_MS,
        }),
      ],
    });


    // Set as global meter provider
    metrics.setGlobalMeterProvider(meterProviderInstance);
    Logger.info(EnrollmentEvent.OTEL_INIT_SUCCESS);
  } catch (error) {
    Logger.logError(EnrollmentEvent.OTEL_INIT_FAILED, error);
    // Don't throw - telemetry failure shouldn't break the app
  }
}

/**
 * Helper function to safely record metrics
 * Wraps metric operations in try-catch to prevent app crashes
 */
export function safeRecordMetric(fn: () => void): void {
  if (!config.enableOtelMetrics) {
    return;
  }

  try {
    fn();
  } catch (error) {
    Logger.logError(EnrollmentEvent.OTEL_METRIC_ERROR, error);
  }
}

function getOrGenerateDeviceId(): string {
  let deviceId = store.get('deviceId');
  if (!deviceId) {
    deviceId = crypto.randomUUID();
    store.set('deviceId', deviceId);
  }
  return deviceId;
} 