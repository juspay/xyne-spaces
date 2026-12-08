import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

/** `/mettle/employee`: employee details from the external Mettle API (same org only). */
export const employee = route('/employee', {
  /** The handler checks `email` itself (400 with its own message). */
  details: {
    method: 'GET',
    path: '/details',
    query: z.object({ email: z.unknown().optional() }),
    response: z.object({
      assigned_emp_id: z.string().nullable(),
      current_landmark: z.string().nullable(),
      current_location: z.string().nullable(),
      email: z.string(),
      employee_status: z.string(),
      in_office: z.string().nullable(),
      last_seen_at: z.string().nullable(),
      location: z.string().nullable(),
      name: z.string(),
      work_mode: z.string().nullable(),
    }),
  },
});
