
/**
 * A deeply readonly JSON value: the same definition as `ReadonlyJSONValue` in `@rocicorp/zero`
 * (shared/src/json.ts), kept here so contracts does not depend on Zero. Types are structural, so
 * values typed with either are interchangeable.
 */
export type ReadonlyJSONValue =
  | null
  | string
  | boolean
  | number
  | ReadonlyArray<ReadonlyJSONValue>
  | ReadonlyJSONObject;

/** Like `ReadonlyJSONValue`, an object. */
export type ReadonlyJSONObject = {
  readonly [key: string]: ReadonlyJSONValue | undefined;
};
