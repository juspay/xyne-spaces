interface MutatorOptions {
  args: unknown;
}

interface PatchableMutator {
  mutatorName: string;
  fn: (options: MutatorOptions) => Promise<unknown>;
}

const patchedMutators = new WeakSet<object>();
const localArgsByWireArgs = new Map<string, unknown>();

const keyOf = (mutatorName: string, wireArgs: unknown): string =>
  `${mutatorName}:${JSON.stringify(wireArgs)}`;

/**
 * Makes the local (optimistic) run of one mutation use `localArgs` in place of the
 * `wireArgs` it is sent with. A mutator object is shared by every call of that mutator, so
 * its `fn` is patched once and looks the args up per call. Returns a function that drops
 * the entry; call it once the mutation has settled.
 */
export function registerLocalArgs(mutator: object, wireArgs: unknown, localArgs: unknown): () => void {
  const patchable = mutator as PatchableMutator;
  if (!patchedMutators.has(mutator)) {
    patchedMutators.add(mutator);
    const originalFn = patchable.fn;
    patchable.fn = options => {
      const key = keyOf(patchable.mutatorName, options.args);
      return originalFn(
        localArgsByWireArgs.has(key) ? { ...options, args: localArgsByWireArgs.get(key) } : options,
      );
    };
  }

  const key = keyOf(patchable.mutatorName, wireArgs);
  localArgsByWireArgs.set(key, localArgs);
  return () => {
    if (localArgsByWireArgs.get(key) === localArgs) localArgsByWireArgs.delete(key);
  };
}
