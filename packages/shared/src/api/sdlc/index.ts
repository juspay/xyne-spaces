import { route } from '../../enc-contracts/api-route.js';
import { claw } from './claw/index.js';

/** `/sdlc`: SDLC hubs. Key order is the mount order. */
export const sdlc = route('/sdlc', { claw });
