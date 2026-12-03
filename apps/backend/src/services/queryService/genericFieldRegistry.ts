import { FieldInfo, FieldType, AvailableFields, getPrismaModelName, isSupportedEntityType } from './types';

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

/**
 * The fields the analytics query offers: the model's queryable columns only. Custom fields are not
 * offered: their values live in form_entity_values, whose text is encrypted, so the query reads
 * none of them (like ticket title and description).
 */
export class GenericFieldRegistry {
  private static instance: GenericFieldRegistry | null = null;

  private constructor() {}

  static async initialize(): Promise<void> {
    if (SCHEMA_CACHE.size > 0) {
      return; // Already initialized
    }
    await initSchemaCache();
  }

  static getInstance(): GenericFieldRegistry {
    if (!GenericFieldRegistry.instance) {
      GenericFieldRegistry.instance = new GenericFieldRegistry();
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

  getAvailableFields(entityType: string): AvailableFields {
    return { system: this.getSystemFields(entityType), custom: [] };
  }
}
