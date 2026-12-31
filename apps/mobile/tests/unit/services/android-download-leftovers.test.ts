import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

/**
 * Android attachment downloads leave no file behind that cleanup cannot find: the file is written
 * under the name it was given (cancel and cleanup look for that name), and a failed or cancelled
 * job's partial file is removed at once. Read from source: the Kotlin is copied in by the plugin.
 */
const read = (path: string): string => readFileSync(resolve(process.cwd(), path), 'utf8');
const CLIENT = read('plugins/android-modules/http/MtlsNetworkClient.kt');
const SERVICE = read('plugins/android-modules/downloads/AttachmentDownloadService.kt');

describe('android download leftovers', () => {
  it('writes a download under the path it was given, never URL-decoded again', () => {
    const strip = CLIENT.match(/private fun stripFileScheme[\s\S]*?\n\n/)?.[0] ?? '';
    assert.match(strip, /path\.removePrefix\("file:\/\/"\)/);
    assert.doesNotMatch(strip, /URLDecoder/);
    assert.doesNotMatch(CLIENT, /URLDecoder\.decode/);
  });

  it('removes a failed or cancelled job’s files when the download stops', () => {
    const handler = SERVICE.slice(
      SERVICE.indexOf('} catch (error: Exception) {\n            val cancelledJob'),
      SERVICE.indexOf('} finally {\n            activeJobId.set(null)'),
    );
    assert.ok(handler.length > 0, 'the job failure handler is found');
    const cleanup = handler.indexOf('deleteJobFiles(current)');
    assert.ok(cleanup >= 0, 'the handler deletes the job files');
    assert.ok(cleanup < handler.indexOf('if (cancelledJob) {'), 'for both outcomes');
  });

  it('deletes the partial file and its resume metadata with a job', () => {
    const del = SERVICE.match(/private fun deleteStagingFiles[\s\S]*?\n {4}\}\n/)?.[0] ?? '';
    assert.match(del, /\.part"\)\.delete\(\)/);
    assert.match(del, /\.part\.meta"\)\.delete\(\)/);
  });

  it('drops an in-app download’s partial file on any failure', () => {
    // In-app downloads never resume, so a failure (not only a cancel) leaves nothing behind.
    assert.match(
      CLIENT,
      /if \(!resume \|\| error\.message == "Download cancelled"\) \{\n\s*partFile\.delete\(\)\n\s*validatorFile\.delete\(\)/,
    );
  });
});
