import { route } from '../../enc-contracts/api-route.js';
import { claw } from './claw/index.js';

/** `/tickets`: tickets. Key order is the mount order. */
export const tickets = route('/tickets', { claw });
