/** The Kubernetes API's reads of a claim whose sandbox is ready at once. */
export const readySandbox = {
  getNamespacedCustomObject: async ({ plural }: { plural: string }): Promise<unknown> =>
    plural === "sandboxclaims" ? { status: { sandbox: { name: "box" } } } : { status: { conditions: [{ type: "Ready", status: "True" }] } },
};
