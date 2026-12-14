import { app } from 'electron';
import { config } from './config';

// Imported first by main.ts: every module-level electron-store resolves app.getPath('userData')
// when it is constructed, so the flavor's userData must be set before any of them loads.
// Otherwise a dev or sandbox build reads and writes the installed prod app's stores.
if (process.platform === 'darwin') {
  app.setName(config.APP_NAME);
}

if (config.USER_DATA_SUFFIX) {
  app.setPath('userData', `${app.getPath('userData')}${config.USER_DATA_SUFFIX}`);
}
