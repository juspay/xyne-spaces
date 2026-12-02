import { route } from '../../enc-contracts/api-route.js';
import { claw } from './claw/index.js';

/** `/memory`: memory documents. Key order is the mount order. */
export const memory = route('/memory', { claw });
