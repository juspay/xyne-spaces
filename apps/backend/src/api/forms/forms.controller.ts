import { AccessType, FormFieldType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { repositories } from '@/database/repositories';
import { ContractError, controller } from '@/framework/api';
import { formService } from '@/services/formService';
import type { AuthenticatedUser } from '@/types/express';
import { logger } from '@/utils/logger';

/** Forms (FormController before): no req/res, same rules and answers. */

const isElevatedFormEditor = (user: AuthenticatedUser): boolean =>
  user.orgRole === 'OWNER' || user.orgRole === 'ADMIN' || user.role === 'OWNER' || user.role === 'ADMIN';

async function hasFormsAccess(userId: string, requiredAccess: AccessType): Promise<boolean> {
  const formsResource = await repositories.resources.findByName('FORMS');
  if (!formsResource) return false;
  return repositories.resourceAccess.hasAccess(userId, formsResource.id, requiredAccess);
}

/** Same workspace, and an elevated editor, the form's creator, or FORMS access. */
async function isFormAccessibleToUser(form: { workspaceId: string; createdBy: string }, user: AuthenticatedUser, requiredAccess: AccessType): Promise<boolean> {
  if (!user.workspaceId || form.workspaceId !== user.workspaceId) return false;
  if (isElevatedFormEditor(user) || form.createdBy === user.id) return true;
  return hasFormsAccess(user.id, requiredAccess);
}

const isExpectedFormInputError = (error: unknown): error is Error => {
  if (!(error instanceof Error)) return false;
  const { message } = error;
  return (
    message === 'At least one field is required' ||
    message === 'All fields must have a name' ||
    message === 'Fields must include fieldName and fieldType' ||
    message === 'Duplicate field IDs are not allowed' ||
    message === 'Duplicate field names are not allowed' ||
    message === 'Field names must be unique within a form' ||
    message.includes('must have at least one option') ||
    message.includes('Invalid field type') ||
    message.includes('does not belong to this form') ||
    message.includes('does not belong to this workspace') ||
    message.includes('Cannot resolve project for form fields') ||
    message.includes('A field with this name and type already exists') ||
    message.includes('references an option') ||
    message.includes('can only belong to a branch') ||
    message.includes('cannot belong to a branch')
  );
};

type FieldInput = { fieldName?: string; fieldType?: FormFieldType | string; fieldEnum?: unknown; fieldOptions?: unknown };

/** SELECT fields need at least one option (new clients: fieldOptions {id,value}[]; legacy: fieldEnum string[]). */
function checkSelectOptions(fields: FieldInput[]): void {
  for (const field of fields) {
    if (field.fieldType === FormFieldType.SINGLE_SELECT || field.fieldType === FormFieldType.MULTI_SELECT) {
      const options = (field.fieldOptions ?? field.fieldEnum) as unknown[] | undefined;
      if (!options || options.length === 0) throw new Error(`Field "${field.fieldName}" must have at least one option`);
    }
  }
}

/** A form write's failure as the controller answered it. */
function writeFailure(error: unknown, logMessage: string): ContractError {
  if (error instanceof ContractError) return error;
  logger.error(logMessage, error);
  if (isExpectedFormInputError(error)) return new ContractError(400, { error: error.message });
  const err = error as { code?: string; meta?: { target?: string[] | string } };
  if (err.code === 'P2002' && err.meta?.target?.includes('formName')) {
    return new ContractError(400, { error: 'A form with this name already exists' });
  }
  // The controller sent nothing here (another unique constraint): the request hung. It answers now.
  return new ContractError(500, { error: 'Internal server error' });
}

function requireUser(user: AuthenticatedUser | undefined): AuthenticatedUser {
  if (!user?.id) throw new ContractError(403, { error: 'Authentication required' });
  return user;
}

/** GET /forms/global-fields?projectId= : a project's reusable fields, for autocomplete. */
export const globalFields = controller(api.forms.globalFields, async (input) => {
  const user = requireUser(input.user);
  if (!user.workspaceId) throw new ContractError(403, { error: 'Authentication required' });
  try {
    return await formService.getGlobalFields({ projectId: input.query.projectId, workspaceId: user.workspaceId });
  } catch (error) {
    logger.error('Error getting global fields:', error);
    throw new ContractError(500, { error: 'Internal server error' });
  }
});

/** POST /forms: answers 201. */
export const createForm = controller(api.forms.create, async (input, reply) => {
    reply.status(201);
  const user = requireUser(input.user);
  try {
    const { formName, formDescription, contextType, entityType, fields, projectId } = input.body;
    checkSelectOptions(fields);
    return await formService.createFormWithFields({
      formName,
      formDescription,
      contextType: contextType as never,
      entityType: entityType as never,
      ...(projectId ? { projectId } : {}),
      workspaceId: user.workspaceId!,
      fields: fields as never,
      createdBy: user.id,
    });
  } catch (error) {
    throw writeFailure(error, 'Error creating form:');
  }
});

/** GET /forms/:id: the form with its fields. */
export const getForm = controller(api.forms.get, async (input) => {
  const user = requireUser(input.user);
  try {
    const form = await formService.findFormWithFields(input.params.id);
    if (!form) throw new ContractError(404, { error: 'Form not found' });
    if (!(await isFormAccessibleToUser(form, user, AccessType.READ))) throw new ContractError(403, { error: 'Forbidden' });
    return form;
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error getting form:', error);
    throw new ContractError(500, { error: 'Internal server error' });
  }
});

/** POST /forms/:id: replaces the form's name, description and fields. */
export const updateForm = controller(api.forms.update, async (input) => {
  const user = requireUser(input.user);
  try {
    const { formName, formDescription, fields, projectId } = input.body;
    checkSelectOptions(fields);
    const existing = await formService.findFormWithFields(input.params.id);
    if (!existing) throw new ContractError(404, { error: 'Form not found' });
    if (!(await isFormAccessibleToUser(existing, user, AccessType.WRITE))) throw new ContractError(403, { error: 'Forbidden' });
    return await formService.updateFormWithFields(input.params.id, {
      formName,
      formDescription,
      ...(projectId ? { projectId } : {}),
      fields: fields.map((field) => ({
        ...(field.fieldId !== undefined ? { fieldId: field.fieldId } : {}),
        ...(field.fieldName !== undefined ? { fieldName: field.fieldName } : {}),
        ...(field.fieldType !== undefined ? { fieldType: field.fieldType as FormFieldType } : {}),
        ...(field.fieldEnum !== undefined ? { fieldEnum: field.fieldEnum as never } : {}),
        ...(field.fieldOptions !== undefined ? { fieldOptions: field.fieldOptions } : {}),
        ...(field.isOptional !== undefined ? { isOptional: field.isOptional } : {}),
        ...(field.parentOptionId !== undefined ? { parentOptionId: field.parentOptionId } : {}),
      })),
    });
  } catch (error) {
    throw writeFailure(error, 'Error updating form:');
  }
});
