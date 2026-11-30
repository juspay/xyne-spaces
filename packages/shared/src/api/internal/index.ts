import { route } from '../../enc-contracts/api-route.js';
import { claw } from './claw/index.js';

/** `/internal`: service-to-service routes. Key order is the mount order. */
export const internal = route('/internal', { claw });
