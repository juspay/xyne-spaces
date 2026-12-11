// Xyne's own built-ins: the sandbox profiles and shared read-only sandbox for
// our repos, their template rotation, and the subagents and connectors for our
// internal tools. A client stack sets XYNE_INTERNAL_BUILTINS=false so none of
// it is listed, routed to or sent to the model. Unset keeps today's behaviour.

export function internalBuiltinsEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return (env["XYNE_INTERNAL_BUILTINS"] ?? "").trim().toLowerCase() !== "false";
}
