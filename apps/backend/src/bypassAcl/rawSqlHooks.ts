/**
 * Calls `onRaw` for each raw statement, which runs unchanged. Here because raw SQL may only be named
 * in bypassAcl; imports nothing, so the ACL extension can use it.
 */
export function rawSqlHooks(onRaw: () => void) {
  const hook = <A, R>({ args, query }: { args: A; query: (args: A) => R }): R => {
    onRaw();
    return query(args);
  };
  return { $queryRaw: hook, $executeRaw: hook, $queryRawUnsafe: hook, $executeRawUnsafe: hook };
}
