import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';
import { FormFieldType } from '../../zero/types.js';

const dateish = z.union([z.date(), z.string()]);

// Forms (dashboard login): a form and its fields. Access: same workspace, and an admin/owner, the
// creator, or FORMS access (checked by the controller).

const fieldType = z.nativeEnum(FormFieldType);
/** A form, as stored. */
const formRow = z.object({
  id: z.string(),
  formName: z.string(),
  formDescription: z.string().nullable(),
  entityType: z.string(),
  contextType: z.string(),
  workspaceId: z.string(),
  createdBy: z.string(),
  createdAt: dateish,
  updatedAt: dateish,
});

/** One field as a client sends it. SELECT fields need options: fieldOptions ({id, value}[]) or, from old clients, fieldEnum. */
const formField = z.object({
  fieldId: z.string().optional(),
  fieldName: z.string().min(1, 'All fields must have a name and type'),
  fieldType: z.string().min(1, 'All fields must have a name and type'),
  fieldEnum: z.unknown().optional(),
  fieldOptions: z.array(z.object({ id: z.string(), value: z.string() })).optional(),
  isOptional: z.boolean().optional(),
  /** Id of an option in another field's fieldOptions: this field only applies in that branch. */
  parentOptionId: z.string().nullable().optional(),
});
const fields = z.array(formField).min(1, 'At least one field is required');

/** `/forms`: forms and their fields (`/global-fields` before `/:id`). Key order is the mount order. */
export const forms = route('/forms', {
  create: {
    method: 'POST',
    path: '',
    body: z.object({
      formName: z.string().min(1, 'Form name is required'),
      formDescription: z.string().optional(),
      contextType: z.string().min(1, 'Context type is required'),
      entityType: z.string().min(1, 'Entity type is required'),
      fields,
      projectId: z.string().optional(),
    }),
    response: formRow,
  },
  globalFields: {
    method: 'GET',
    path: '/global-fields',
    query: z.object({ projectId: z.string().min(1, 'Project ID is required') }),
    response: z.array(
      z.object({
        id: z.string(),
        projectId: z.string(),
        fieldName: z.string(),
        fieldType: fieldType,
        fieldEnum: z.unknown(),
        fieldOptions: z.unknown(),
      }),
    ),
  },
  get: { method: 'GET', path: '/:id', params: z.object({ id: z.string().min(1) }), response: formRow.extend({
      fields: z.array(
        z.object({
          id: z.string(),
          formId: z.string(),
          fieldName: z.string(),
          fieldType: fieldType,
          fieldEnum: z.unknown(),
          fieldOptions: z.string().nullable(),
          isOptional: z.boolean(),
          sequenceNumber: z.number(),
          createdAt: dateish,
          updatedAt: dateish,
          parentOptionId: z.string().nullable().optional(),
          membershipId: z.string().optional(),
        }),
      ),
    }) },
  update: {
    method: 'PUT',
    path: '/:id',
    params: z.object({ id: z.string().min(1) }),
    body: z.object({ formName: z.string().min(1, 'Form name is required'), formDescription: z.string().optional(), fields, projectId: z.string().optional() }),
    response: formRow,
  },
});
