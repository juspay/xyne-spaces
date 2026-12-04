import { Prisma } from '@prisma/client';
import { FieldInfo, FieldType, AvailableFields, ANALYTICS_ENTITIES, getPrismaModelName, isSupportedEntityType } from './types';

/** Prisma's scalar type names, as the generated client's DMMF gives them (`field.type`). */
export type PrismaFieldType = 'String' | 'Int' | 'Float' | 'Decimal' | 'BigInt' | 'Boolean' | 'DateTime' | 'Json' | 'Bytes';

export interface FieldMetadata {
  name: string;
  type: PrismaFieldType;
  isRequired: boolean;
  isId: boolean;
  sortable: boolean;
  filterable: boolean;
  aggregatable: boolean;
}

const PRISMA_TO_FIELD_TYPE: Record<PrismaFieldType, FieldType | null> = {
  String: 'string',
  Int: 'number',
  Float: 'number',
  Decimal: 'number',
  BigInt: 'number',
  Boolean: 'boolean',
  DateTime: 'date',
  // Not queryable: a JSON or binary column has no single value to filter, group or sort on.
  Json: null,
  Bytes: null,
};

const AGGREGATABLE_TYPES: ReadonlySet<PrismaFieldType> = new Set(['Int', 'Float', 'DateTime', 'String']);

/**
 * Each analytics model's queryable columns, from the generated client's own DMMF (Prisma.dmmf):
 * what the client was generated from, so it always matches the running client. Built once, when
 * this module loads. Fields keep the schema's order.
 */
const MODEL_FIELDS: ReadonlyMap<Prisma.ModelName, ReadonlyMap<string, FieldMetadata>> = (() => {
  const byModel = new Map<Prisma.ModelName, Map<string, FieldMetadata>>();
  for (const { model, columns } of Object.values(ANALYTICS_ENTITIES)) {
    const dmmfModel = Prisma.dmmf.datamodel.models.find(m => m.name === model);
    if (!dmmfModel) throw new Error(`[analytics-query] model ${model} is not in the Prisma client`);
    const allowed = new Set<string>(columns);
    const fields = new Map<string, FieldMetadata>();
    for (const field of dmmfModel.fields) {
      if (!allowed.has(field.name)) continue;
      const type = field.type as PrismaFieldType;
      // The column lists are typed by the client's scalar fields, so only the column's kind of
      // value can be wrong here: a list or JSON column listed by mistake.
      if (field.kind !== 'scalar' || field.isList || PRISMA_TO_FIELD_TYPE[type] === null) {
        throw new Error(`[analytics-query] ${model}.${field.name} (${field.type}) cannot be queried`);
      }
      fields.set(field.name, {
        name: field.name,
        type,
        isRequired: field.isRequired,
        isId: field.isId,
        sortable: true,
        filterable: true,
        aggregatable: AGGREGATABLE_TYPES.has(type),
      });
    }
    byModel.set(model, fields);
  }
  return byModel;
})();

export function getModelFields(modelName: Prisma.ModelName): ReadonlyMap<string, FieldMetadata> | undefined {
  return MODEL_FIELDS.get(modelName);
}

export function getFieldMetadata(modelName: Prisma.ModelName, fieldName: string): FieldMetadata | undefined {
  return MODEL_FIELDS.get(modelName)?.get(fieldName);
}

export function hasField(modelName: Prisma.ModelName, fieldName: string): boolean {
  return MODEL_FIELDS.get(modelName)?.has(fieldName) ?? false;
}

function extractFieldsFromModel(modelName: Prisma.ModelName): FieldInfo[] {
  const fields = getModelFields(modelName);
  if (!fields) {
    return [];
  }
  return Array.from(fields.values()).map(metadata => ({
    name: metadata.name,
    // Never null: MODEL_FIELDS holds only the types that map.
    type: PRISMA_TO_FIELD_TYPE[metadata.type] ?? 'string',
    sortable: metadata.sortable,
    filterable: metadata.filterable,
    aggregatable: metadata.aggregatable,
    description: `${modelName} ${metadata.name}`,
  }));
}

/**
 * The fields the analytics query offers: the model's queryable columns only. Custom fields are not
 * offered: their values live in form_entity_values, whose text is encrypted, so the query reads
 * none of them (like ticket title and description).
 */
export class GenericFieldRegistry {
  private static instance: GenericFieldRegistry | null = null;

  private constructor() {}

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
    return extractFieldsFromModel(getPrismaModelName(entityType));
  }

  getAvailableFields(entityType: string): AvailableFields {
    return { system: this.getSystemFields(entityType), custom: [] };
  }
}
