
/**
 * A deeply readonly JSON value: the same definition as `ReadonlyJSONValue` in `@rocicorp/zero`,
 * copied here so @xyne/transform does not depend on Zero (@xyne/shared keeps its own copy in
 * src/json.ts). Types are structural, so values typed with either are interchangeable.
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
