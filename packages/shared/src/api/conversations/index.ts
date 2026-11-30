import { route } from '../../enc-contracts/api-route.js';
import { claw } from './claw/index.js';

/** `/conversations`: conversations (threads). Key order is the mount order. */
export const conversations = route('/conversations', { claw });
