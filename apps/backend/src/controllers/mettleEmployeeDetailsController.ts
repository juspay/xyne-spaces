import { api } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import { mettleEmployeeDetailsService } from '../services/mettleEmployeeDetailsService';
import { logger } from '../utils/logger';
import { db } from '../database/client';

export class MettleEmployeeDetailsController {
  private static instance: MettleEmployeeDetailsController;

  private constructor() {}

  public static getInstance(): MettleEmployeeDetailsController {
    if (!MettleEmployeeDetailsController.instance) {
      MettleEmployeeDetailsController.instance = new MettleEmployeeDetailsController();
    }
    return MettleEmployeeDetailsController.instance;
  }

  /**
   * Get employee details by email
   * Query params: email (required)
   */
  getEmployeeDetails = controller(api.mettle.employee.details, async (input) => {
    try {
      const { email } = input.query;

      // Validate email query parameter
      if (!email || typeof email !== 'string' || email.trim().length === 0) {
        throw new ContractError(400, {
          error: 'Email query parameter is required and must be a non-empty string',
        });
      }

      const trimmedEmail = email.trim();

      // Restrict lookups to the caller's own org: caller and queried email must resolve
      // to the same org (OrgMember is email-keyed).
      const callerEmail = input.user?.email;
      if (!callerEmail) {
        throw new ContractError(403, { error: 'Not authorized' });
      }
      const [callerOrg, targetOrg] = await Promise.all([
        db.orgMember.findFirst({
          where: { email: { equals: callerEmail, mode: 'insensitive' } },
          select: { orgId: true },
        }),
        db.orgMember.findFirst({
          where: { email: { equals: trimmedEmail, mode: 'insensitive' } },
          select: { orgId: true },
        }),
      ]);
      if (!callerOrg || !targetOrg || callerOrg.orgId !== targetOrg.orgId) {
        logger.warn(
          `[Mettle] Rejected cross-org employee lookup by ${callerEmail} for ${trimmedEmail}`,
        );
        throw new ContractError(403, { error: 'Not authorized to view this employee' });
      }

      logger.info(`Fetching employee details for email: ${trimmedEmail}`);

      const employeeDetails = await mettleEmployeeDetailsService.getEmployeeDetailsByEmail(
        trimmedEmail
      );

      if (!employeeDetails) {
        throw new ContractError(404, {
          error: 'Employee not found in Mettle',
          email: trimmedEmail,
        });
      }

      const filteredResponse = {
        assigned_emp_id: employeeDetails.assigned_emp_id,
        current_landmark: employeeDetails.current_landmark,
        current_location: employeeDetails.current_location,
        email: employeeDetails.email,
        employee_status: employeeDetails.employee_status,
        in_office: employeeDetails.in_office,
        last_seen_at: employeeDetails.last_seen_at,
        location: employeeDetails.location,
        name: employeeDetails.name,
        work_mode: employeeDetails.work_mode,
      };

      return filteredResponse;
    } catch (error) {
      if (error instanceof ContractError) throw error;
      if (error instanceof Error) {
        logger.error(`Error in getEmployeeDetails: ${error.message}`);
        throw new ContractError(500, {
          error: 'Failed to fetch employee details',
          message: error.message,
        });
      } else {
        logger.error('Unknown error in getEmployeeDetails');
        throw new ContractError(500, {
          error: 'Failed to fetch employee details',
        });
      }
    }
  });
}

export const mettleEmployeeDetailsController = MettleEmployeeDetailsController.getInstance();
