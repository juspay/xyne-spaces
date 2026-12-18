/**
 * Where the Slack Desk's Slack Web API calls go. In production SLACK_API_BASE_URL is empty and
 * they go to Slack (https://slack.com/api/); the test stack points it at the Desk mock server
 * (tools/xyne-automation/mock-server), so the real Slack Desk code runs against a fake Slack.
 */

import type { WebClientOptions } from '@slack/web-api';
import { config } from '@/config/env';

const SLACK_API_ROOT = 'https://slack.com/api/';

/** The Slack Web API root, ending in a slash. */
export function slackApiRoot(): string {
  const base = config.slackApiBaseUrl;
  return base ? `${base.replace(/\/+$/, '')}/` : SLACK_API_ROOT;
}

/** The URL of one Slack Web API method, e.g. slackApiUrl('chat.postMessage'). */
export function slackApiUrl(method: string): string {
  return `${slackApiRoot()}${method}`;
}

/** WebClient options that send its calls to SLACK_API_BASE_URL when one is set. */
export function slackWebClientOptions(): Pick<WebClientOptions, 'slackApiUrl'> {
  return config.slackApiBaseUrl ? { slackApiUrl: slackApiRoot() } : {};
}
