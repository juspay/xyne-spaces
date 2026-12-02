import { route } from '../../enc-contracts/api-route.js';
import { employee } from './employee/index.js';

// ─── Mettle (/mettle/...): dashboard login. Lookups in the external Mettle API. ─────────────

/** `/mettle`: Mettle lookups. */
export const mettle = route('/mettle', {
  employee,
});
