import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const read = (path: string): string => readFileSync(resolve(process.cwd(), path), 'utf8');
const INTENT = read('plugins/recording-widget-ios/StopRecordingIntent.swift');
const MODULE = read('plugins/ios-modules/RecordingWidgetModule.swift');

describe('iOS recording widget stop', () => {
  it('writes a stop request to the App Group before posting the Darwin notification', () => {
    const write = INTENT.indexOf('forKey: Self.stopRequestedAtKey');
    const post = INTENT.indexOf('RecordingWidgetDarwinNotificationCenter.post(.requestStop)');
    assert.ok(write > 0 && post > write);
  });

  it('stops only on a fresh request from the App Group, used once', () => {
    assert.match(
      MODULE,
      /guard module\.takeStopRequest\(\) else \{ return \}\n\s*module\.sendEvent/,
    );
    assert.match(MODULE, /defaults\.removeObject\(forKey: Self\.stopRequestedAtKey\)/);
    assert.match(MODULE, /ageMs <= Self\.stopRequestMaxAgeMs/);
    // Both sides agree on the key.
    for (const source of [INTENT, MODULE]) {
      assert.match(source, /stopRequestedAtKey = "recording_stop_requested_at_ms"/);
    }
  });
});
