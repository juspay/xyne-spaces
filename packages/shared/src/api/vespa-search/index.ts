import { route } from '../../enc-contracts/api-route.js';
import { claw } from './claw/index.js';

/** `/vespaSearch`: cmd+K search. Key order is the mount order. */
export const vespaSearch = route('/vespaSearch', { claw });
