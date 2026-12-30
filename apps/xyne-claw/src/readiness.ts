/** GET /healthz/ready: whether this pod takes runs, and how many it has. */
export function readinessReply(draining: boolean, activeRuns: number): { status: number; body: Record<string, unknown> } {
  return { status: draining ? 503 : 200, body: { status: draining ? "draining" : "ready", service: "xyne-claw", activeRuns } };
}
