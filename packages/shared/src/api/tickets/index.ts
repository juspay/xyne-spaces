import { route } from '../../enc-contracts/api-route.js';
import { claw } from './claw/index.js';
import { emails } from './emails/index.js';

/** `/tickets`: tickets (`/claw` before `/:ticketId/...`). Key order is the mount order. */
export const tickets = route('/tickets', { claw, emails });
