import { PrismaClient } from '@prisma/client';
import { FormFieldType } from '@xyne/shared';
import { FieldInfo, FieldType, AvailableFields, getPrismaModelName, isSupportedEntityType, isValidFormEntityType } from './types';
import {logger} from '@/utils/logger';

const FORM_FIELD_TYPE_MAPPING: Record<FormFieldType, FieldType> = {
  STRING: 'string',
  NUMBER: 'number',
  BOOLEAN: 'boolean',
  DATE: 'date',
  SINGLE_SELECT: 'select',
  MULTI_SELECT: 'select',
  USER: 'string',
  DOC: 'string',
  TICKET: 'string'
};

export type PrismaFieldType = 'String' | 'Int' | 'Float' | 'Boolean' | 'DateTime' | 'Json' | 'BigInt';

export interface FieldMetadata {
  name: string;
  type: PrismaFieldType;
  isRequired: boolean;
  isId: boolean;
  enumValues?: string[];
  sortable: boolean;
  filterable: boolean;
  aggregatable: boolean;
}


/**
 * The columns analytics may read, per model. Anything else (ids of internal records, routing
 * handles, deprecated columns, ticket text) is not selectable, filterable or groupable.
 * Only plaintext structured columns belong here: a client-encrypted column (UNREADABLE_COLUMNS in
 * zero/unreadableColumns.ts) holds ciphertext that filters and groups cannot match. Ticket text
 * (title and description) is left out: the description is encrypted, and the title is free text
 * that is to be encrypted the same way. A model missing here exposes none of its columns.
 */
const QUERYABLE_COLUMNS: Record<string, ReadonlySet<string>> = {
  Ticket: new Set([
    'id', 'xyneId', 'status', 'statusV2', 'priority', 'stageName', 'ticketType',
    'assignedTo', 'createdBy', 'updatedBy', 'closedBy',
    'projectId', 'boardId', 'channelId', 'userGroupId',
    'createdAt', 'updatedAt', 'statusUpdatedAt', 'closedAt', 'eta', 'firstRespondedAt', 'lastEmailAt',
    'isStageOverdue', 'isArchived', 'emailCount',
    'aiCategory', 'aiSubCategory', 'aiPriority',
  ]),
  UserWorkloadMapping: new Set([
    'id', 'userId', 'userGroupId', 'boardId', 'activeTasks', 'totalTasks', 'createdAt', 'updatedAt', 'createdBy',
  ]),
};

const SCHEMA_CACHE = new Map<string, Map<string, FieldMetadata>>();

async function initSchemaCache(): Promise<void> {
  // Dynamic import to avoid ES module compatibility issues
  const { getDMMF } = await import('@prisma/internals');
  const dmmf = await getDMMF({ datamodelPath: './prisma/schema.prisma' });

  for (const model of dmmf.datamodel.models) {
    const fields = new Map<string, FieldMetadata>();
    const queryable = QUERYABLE_COLUMNS[model.name];

    for (const field of model.fields) {
      if (field.kind === 'object') {
        continue;
      }
      if (!queryable?.has(field.name)) {
        continue;
      }
      const fieldType = field.type as PrismaFieldType;
      if (fieldType === 'Json') {
        continue;
      }

      // Get enum values for enum fields
      let enumValues: string[] | undefined;
      if (field.kind === 'enum') {
        const enumType = dmmf.datamodel.enums.find(e => e.name === field.type);
        enumValues = enumType?.values.map(v => v.name);
      }

      fields.set(field.name, {
        name: field.name,
        type: fieldType,
        isRequired: field.isRequired,
        isId: field.isId,
        enumValues,
        sortable: true,
        filterable: true,
        aggregatable: ['Int', 'Float', 'DateTime', 'String'].includes(fieldType),
      });
    }

    SCHEMA_CACHE.set(model.name, fields);
  }
}

export function getModelFields(modelName: string): Map<string, FieldMetadata> | undefined {
  return SCHEMA_CACHE.get(modelName);
}

export function getFieldMetadata(modelName: string, fieldName: string): FieldMetadata | undefined {
  return SCHEMA_CACHE.get(modelName)?.get(fieldName);
}

export function hasField(modelName: string, fieldName: string): boolean {
  return SCHEMA_CACHE.get(modelName)?.has(fieldName) ?? false;
}


function mapPrismaTypeToFieldType(metadata: FieldMetadata): FieldType {
  if (metadata.enumValues && metadata.enumValues.length > 0) {
    return 'select';
  }

  switch (metadata.type) {
    case 'String':
      return 'string';
    case 'Int':
    case 'Float':
    case 'BigInt':
      return 'number';
    case 'Boolean':
      return 'boolean';
    case 'DateTime':
      return 'date';
    case 'Json':
      return 'string';
    default:
      return 'string';
  }
}


function extractFieldsFromModel(modelName: string): FieldInfo[] {
  const fields = getModelFields(modelName);
  if (!fields) {
    return [];
  }

  return Array.from(fields.values()).map(metadata => {
    const fieldType = mapPrismaTypeToFieldType(metadata);

    return {
      name: metadata.name,
      type: fieldType,
      sortable: metadata.sortable,
      filterable: metadata.filterable,
      aggregatable: metadata.aggregatable,
      enumType: metadata.enumValues ? `${modelName}.${metadata.name}` : undefined,
      enumValues: metadata.enumValues,
      description: `${modelName} ${metadata.name}`,
    };
  });
}

export class GenericFieldRegistry {
  private static instance: GenericFieldRegistry | null = null;
  private prisma: PrismaClient;

  private constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  static async initialize(): Promise<void> {
    if (SCHEMA_CACHE.size > 0) {
      return; // Already initialized
    }
    await initSchemaCache();
  }

  static getInstance(prisma: PrismaClient): GenericFieldRegistry {
    if (!GenericFieldRegistry.instance) {
      GenericFieldRegistry.instance = new GenericFieldRegistry(prisma);
    }
    return GenericFieldRegistry.instance;
  }

  getSystemFields(entityType: string): FieldInfo[] {
    if (!isSupportedEntityType(entityType)) {
      return [];
    }
    const modelName = getPrismaModelName(entityType);
    return extractFieldsFromModel(modelName);
  }

  async getCustomFields(entityType: string): Promise<FieldInfo[]> {
    if (!isValidFormEntityType(entityType)) {
      return [];
    }
    try {
      const forms = await this.prisma.form.findMany({
        where: { entityType },
        select: { id: true },
      });

      if (forms.length === 0) {
        return [];
      }

      const formIds = forms.map(f => f.id);

      const formFields = await this.prisma.formFields.findMany({
        where: { formId: { in: formIds } },
        select: {
          id: true,
          globalFieldId: true,
          fieldName: true,
          fieldType: true,
          globalField: { select: { id: true, fieldName: true, fieldType: true } },
        },
      });

      // Resolve definitions (global or legacy) and dedupe by resolved field id, since
      // a single global field can be referenced by many forms.
      const byFieldId = new Map<string, FieldInfo>();
      for (const ff of formFields) {
        const resolvedId = ff.globalFieldId ?? ff.id;
        const resolvedName = ff.globalField?.fieldName ?? ff.fieldName;
        const rawFieldType = ff.globalField?.fieldType ?? ff.fieldType;
        if (!resolvedName || !rawFieldType || byFieldId.has(resolvedId)) {
          continue;
        }

        const fieldType = FORM_FIELD_TYPE_MAPPING[rawFieldType as FormFieldType];

        // Determine sortable, filterable, aggregatable based on field type
        const sortable = fieldType === 'string' || fieldType === 'number' || fieldType === 'date' || fieldType === 'boolean';
        const aggregatable = fieldType === 'number' || fieldType === 'date';

        byFieldId.set(resolvedId, {
          name: resolvedName,
          fieldId: resolvedId,
          type: fieldType,
          sortable,
          filterable: true,
          aggregatable,
          description: `Custom field: ${resolvedName}`,
          ...(rawFieldType === 'STRING' && { exactMatchOnly: true }),
        });
      }

      return Array.from(byFieldId.values());
    } catch (error) {
      logger.error('Error fetching custom fields:', error);
      return [];
    }
  }


  async getAvailableFields(entityType: string): Promise<AvailableFields> {
    const systemFields = this.getSystemFields(entityType);
    const customFields = await this.getCustomFields(entityType);

    return {
      system: systemFields,
      custom: customFields,
    };
  }
}
