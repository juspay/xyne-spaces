import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { resolve } from 'node:path';

const setupSource = readFileSync(
  resolve(process.cwd(), 'src/notifications/display/notificationSetup.ts'),
  'utf8',
);
const displaySource = readFileSync(
  resolve(process.cwd(), 'src/notifications/display/presentNotification.ts'),
  'utf8',
);
const sosSource = readFileSync(resolve(process.cwd(), 'src/notifications/sos/display.ts'), 'utf8');

test('ordinary Android notification channels default to private lock-screen visibility', () => {
  assert.equal((setupSource.match(/visibility: AndroidVisibility\.PRIVATE/g) || []).length, 3);
  assert.equal((setupSource.match(/visibility: AndroidVisibility\.PUBLIC/g) || []).length, 1);
});

test('Android message and reminder notifications are private on secure lock screens', () => {
  assert.equal((displaySource.match(/visibility: AndroidVisibility\.PRIVATE/g) || []).length, 3);
  assert.doesNotMatch(displaySource, /visibility: AndroidVisibility\.(PUBLIC|SECRET)/);
  assert.equal((displaySource.match(/category: AndroidCategory\.MESSAGE/g) || []).length, 2);
  assert.equal((displaySource.match(/category: AndroidCategory\.REMINDER/g) || []).length, 1);
});

test('notify-kit patch shows a generic placeholder instead of private content on the lock screen', () => {
  const patch = readFileSync(
    resolve(process.cwd(), 'patches/react-native-notify-kit+10.5.0.patch'),
    'utf8',
  );
  assert.match(patch, /\+\s+builder\.setPublicVersion\(publicBuilder\.build\(\)\);/);
  assert.match(patch, /VISIBILITY_PRIVATE\) return null;/);
  assert.match(patch, /CATEGORY_MESSAGE\.equals\(category\)\) return "New message";/);
  assert.match(patch, /CATEGORY_REMINDER\.equals\(category\)\) return "New reminder";/);
  // The placeholder never copies the body or large icon of the real notification, and takes its
  // title only through lockScreenTitleFor, which keeps it for an SOS alone.
  const publicBlock = patch.slice(
    patch.indexOf('publicBuilder ='),
    patch.indexOf('setPublicVersion'),
  );
  assert.doesNotMatch(publicBlock, /notificationModel\.get(Title|Body|SubTitle)|LargeIcon/);
  assert.match(
    publicBlock,
    /\.setContentTitle\(lockScreenTitleFor\(context, notificationModel, androidModel\)\)/,
  );
});

test('iOS message previews use a generic placeholder when previews are disabled', () => {
  assert.match(setupSource, /hiddenPreviewsShowTitle: false/);
  assert.match(setupSource, /hiddenPreviewsShowSubtitle: false/);
  assert.match(setupSource, /hiddenPreviewsBodyPlaceholder: 'New Xyne Spaces message'/);
});

test('SOS notification shows only its title on a secure lock screen', () => {
  assert.match(sosSource, /visibility: AndroidVisibility\.PRIVATE/);
  assert.doesNotMatch(sosSource, /visibility: AndroidVisibility\.(PUBLIC|SECRET)/);
  assert.match(sosSource, /category: AndroidCategory\.ALARM/);
  const patch = readFileSync(
    resolve(process.cwd(), 'patches/react-native-notify-kit+10.5.0.patch'),
    'utf8',
  );
  assert.match(
    patch,
    /CATEGORY_ALARM\.equals\(category\)\) return "SOS alert\. Unlock to see details\.";/,
  );
  // Only an SOS keeps its own title there, and nothing ever copies the message.
  const title = patch.slice(patch.indexOf('private static CharSequence lockScreenTitleFor'));
  assert.match(
    title,
    /if \(NotificationCompat\.CATEGORY_ALARM\.equals\(androidModel\.getCategory\(\)\)/,
  );
  assert.match(title, /return TextUtils\.fromHtml\(notificationModel\.getTitle\(\)\);/);
  assert.match(title, /return context\.getApplicationInfo\(\)\.loadLabel/);
  assert.doesNotMatch(patch, /notificationModel\.get(Body|SubTitle)\(\)/);
});
