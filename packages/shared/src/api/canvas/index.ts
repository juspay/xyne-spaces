import { route } from '../../enc-contracts/api-route.js';
import { claw } from './claw/index.js';

/** `/canvas`: canvases. Key order is the mount order. */
export const canvas = route('/canvas', { claw });
