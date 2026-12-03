import { route } from '../../enc-contracts/api-route.js';
import { claw } from './claw/index.js';

/** `/query`: read queries. Key order is the mount order. */
export const query = route('/query', { claw });
