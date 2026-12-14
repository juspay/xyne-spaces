// defineRequestContract(): a contract = a zod schema + the facts wanted from each unreadable field
// (`sourceToDerived`). Mutators, API routes and gateway answers are all written with it.
import type { z } from 'zod';
import type { Derivable, ExtractorName, ExtractorOfKind, ExtractorOutput } from './extractors.js';
import { AnyUnreadable, Unreadable, unreadableFieldKinds, type KindOfUnreadable, type ValueOfUnreadable } from './unreadable.js';
import type { UnreadableKind } from './unreadable-kind.js';

declare const encryptedBrand: unique symbol;
/** A field value the client encrypts: the handler only ever sees it as ciphertext. */
export type Encrypted<T = string> = T & { readonly [encryptedBrand]: true };

type FieldName<S extends z.ZodObject> = Extract<keyof z.input<S>, string>;

/** The facts derived from one source field: fact name -> its handle (`derive.<name>`), the key and the handle must agree. */
export type DerivedSpec = { readonly [N in ExtractorName]?: Derivable<N> };

/** `DerivedSpec` for a field of kind `K`: naming an extractor of another kind is a compile error. */
export type DerivedSpecFor<K extends UnreadableKind> = {
  readonly [N in ExtractorName]?: N extends ExtractorOfKind<K> ? Derivable<N> : never;
};

/** The kind of a schema's field `K`: its `unreadable.<kind>()` marker, else a client-encrypted string. */
type SourceKind<S extends z.ZodObject, K> = K extends keyof z.output<S>
  ? [KindOfUnreadable<z.output<S>[K]>] extends [never]
    ? 'string'
    : KindOfUnreadable<z.output<S>[K]>
  : 'string';

/** `SourceToDerived` for schema `S`: each field's facts restricted to extractors of the field's kind. */
type SourceToDerivedOf<S extends z.ZodObject> = { readonly [K in FieldName<S>]?: DerivedSpecFor<SourceKind<S, K>> };

/**
 * Which fields the client encrypts (the sources) and, per source, exactly the facts the handler
 * reads instead of its plaintext:
 *
 *   sourceToDerived: {
 *     content: { userIds: derive.userIds, meetLinks: derive.meetLinks },
 *     subject: {},
 *   }
 *
 * Each key is a field of the schema. Its object names the facts computed from that field's
 * plaintext; `derived.fields.<key>` holds exactly those, nothing more. `{}` means the field is
 * encrypted and stored, nothing is derived from it. This is the single source of truth for
 * extraction: the encryption service computes what it says, and so does the backend when the
 * client sent plaintext. A fact a handler (or its side effects) reads but did not list is a
 * compile error where it is read.
 */
export type SourceToDerived<F extends string = string> = { readonly [K in F]?: DerivedSpec };

/**
 * One API's request type: the zod schema of its body and `sourceToDerived`. The route that
 * uses it attaches it where the route is registered (the path lives only there and, as the
 * rule's `value`, in the encryption service's database). What the sources are encrypted *to*
 * (the rule's `transform`) is policy in that database and reaches the backend and clients
 * through the manifest. The encryption service checks on each request that the contract and
 * the matched rule agree on field names and on which fields are encrypted.
 */
export interface RequestContract<S extends z.ZodObject = z.ZodObject, D extends SourceToDerived = SourceToDerived> {
  kind: 'REQUEST';
  schema: S;
  sourceToDerived: D;
  /** The fields the schema marks `unreadable.<kind>()`: handlers get them as `Unreadable`, see `makeUnreadable`. */
  unreadableFields: readonly string[];
  /** The kind of each of `unreadableFields`. */
  fieldKinds: Readonly<Record<string, UnreadableKind>>;
}

export function defineRequestContract<
  S extends z.ZodObject,
  const D extends SourceToDerivedOf<S> = Record<never, never>,
>(contract: { schema: S; sourceToDerived?: D }): RequestContract<S, D> {
  const fieldKinds = unreadableFieldKinds(contract.schema.shape);
  return {
    kind: 'REQUEST',
    schema: contract.schema,
    sourceToDerived: (contract.sourceToDerived ?? {}) as D,
    unreadableFields: Object.keys(fieldKinds),
    fieldKinds,
  };
}

/** The names of the fields a contract encrypts. */
export function sourceFieldNames(contract: RequestContract): string[] {
  return Object.keys(contract.sourceToDerived);
}

/** `{ <field>: [<fact names>] }`: the contract's `sourceToDerived` in wire form, what the encryption service takes as `contractDerived` and the local extractor runs. */
export function derivedNames(contract: RequestContract): Record<string, ExtractorName[]> {
  return Object.fromEntries(
    Object.entries(contract.sourceToDerived).map(([field, spec]) => [
      field,
      Object.values(spec ?? {}).flatMap(d => (d ? [d.name] : [])),
    ]),
  );
}

/** The names of the fields a schema marks `unreadable.<kind>()`. */
type UnreadableFieldName<S extends z.ZodObject> = {
  [K in keyof z.output<S>]: [KindOfUnreadable<z.output<S>[K]>] extends [never] ? never : K;
}[keyof z.output<S>];

/** Field `K` of `S` as its `Unreadable`, keeping `null` / `undefined` of `T` as they are. */
type Wrapped<S extends z.ZodObject, K, T> = Unreadable<ValueOfUnreadable<z.output<S>[K & keyof z.output<S>]>> | Extract<T, null | undefined>;

/**
 * The body as the client sends it (the schema's input type, before transforms such as
 * `'true'` → `true`), with the `unreadable.<kind>()` fields wrapped in `Unreadable` so a handler
 * cannot read them except through a door (openForZeroWrite, ...), and the other source fields branded as ciphertext. Handlers see
 * this type because the body is validated against the schema only while API client encryption
 * is on and is never replaced by the parsed value; `makeUnreadable` does the wrapping.
 */
export type RequestBody<C> = C extends RequestContract<infer S, infer D>
  ? {
      [K in keyof z.input<S>]: K extends UnreadableFieldName<S>
        ? Wrapped<S, K, z.input<S>[K]>
        : K extends keyof D
          ? Encrypted<z.input<S>[K]>
          : z.input<S>[K];
    }
  : never;

/** `B` with the contract's `unreadable.<kind>()` fields wrapped; every other field keeps `B`'s own type. */
export type UnreadableBody<C, B> = C extends RequestContract<infer S, SourceToDerived>
  ? { [K in keyof B]: K extends UnreadableFieldName<S> ? Wrapped<S, K, B[K]> : B[K] }
  : never;

/**
 * A copy of `body` with the contract's `unreadable.<kind>()` fields wrapped in `Unreadable`, by
 * the kind the contract declares. Run it where the body enters handler code (the route
 * middleware, the first line of a mutator), so the handler never holds those fields as plain
 * values. Absent and null fields stay as they are.
 */
export function makeUnreadable<C extends RequestContract, B extends object>(contract: C, body: B): UnreadableBody<C, B> {
  const wrapped = { ...body } as Record<string, unknown>;
  for (const [field, kind] of Object.entries(contract.fieldKinds)) {
    const value = wrapped[field];
    if (value !== undefined && value !== null && !(value instanceof AnyUnreadable)) {
      // Whatever arrived is wrapped as it is, never left readable; the schema checked its shape.
      wrapped[field] = Unreadable.ofKind(kind, value);
    }
  }
  return wrapped as UnreadableBody<C, B>;
}

/** The facts of one source field: exactly the names its contract entry lists, each with its `ExtractorOutput` type. */
export type FieldDerived<D, F extends keyof D> = {
  [N in Extract<keyof NonNullable<D[F]>, ExtractorName>]: ExtractorOutput[N];
};

/**
 * The facts a handler gets in `derived`: per source field, the facts the contract lists for
 * it. A field is absent when it carried no text (empty, null, not sent); when present, every
 * listed fact is there.
 */
export type RequestDerived<C> = C extends RequestContract<z.ZodObject, infer D>
  ? { version: 2; fields: { [F in keyof D]?: FieldDerived<D, F> } }
  : never;

/** The whole request as the handler sees it: the body as sent, and the derived facts (when there was text to derive from). */
export type RequestOf<C> = { body: RequestBody<C>; derived?: RequestDerived<C> };
