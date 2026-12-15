import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";

/**
 * The values a generated sandbox environment takes from the platform and never
 * from a person: where things run, which images and sizes exist, the fixed
 * addresses of the three services a sandbox may reach.
 *
 * They live in one JSON file that ships next to the deploy files
 * (claw-deployments/kata-infra/generated-environments/platform.json; the
 * private deploy repo overlays it). The file has two parts, checked apart:
 *
 *  - `lists`: what the request form offers (image names, disk sizes, CPU and
 *    memory sizes, the warm count range, the package-manager domains). Enough
 *    to fill in and submit a request.
 *  - `cluster`: what only the cluster's operator knows (namespace, storage
 *    classes, node pool, each image by digest, the git key Secret per git
 *    host, the three service addresses). Needed to GENERATE files. When a
 *    value is missing nothing is generated and the caller is told which one:
 *    there is no default address or image a file could silently carry.
 */

const ipv4 = z.string().regex(/^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/, "must be an IPv4 address");
const dnsLabel = /[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?/;
const dnsName = z
  .string()
  .max(253)
  .regex(new RegExp(`^${dnsLabel.source}(?:\\.${dnsLabel.source})*$`), "must be a lowercase DNS name");
const k8sName = z.string().regex(new RegExp(`^${dnsLabel.source}$`), "must be a Kubernetes name (lowercase letters, digits, dashes)");
const port = z.number().int().min(1).max(65535);
/** A whole number of cores or mebibytes/gibibytes: "2", "500m", "512Mi", "16Gi". */
const quantity = z.string().regex(/^[1-9]\d{0,5}(?:m|Mi|Gi)?$/, 'must be a quantity like "2", "500m" or "16Gi"');
const diskQuantity = z.string().regex(/^[1-9]\d{0,3}Gi$/, 'must be a size like "60Gi"');
/** An image named by its digest: a tag can be pushed again with other content, a digest cannot. */
const imageByDigest = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._/:-]{0,200}@sha256:[a-f0-9]{64}$/, "must name the image by digest (…@sha256:<64 hex>), not by a tag");

const resources = z.strictObject({
  requests: z.strictObject({ cpu: quantity, memory: quantity }),
  limits: z.strictObject({ cpu: quantity, memory: quantity }),
});

const listsSchema = z.strictObject({
  /** id → the name the form shows. The image itself is in cluster.images. */
  images: z.record(k8sName, z.strictObject({ label: z.string().min(1).max(80) })),
  diskSizes: z.array(diskQuantity).min(1),
  /** id → the name the form shows, and what a sandbox and a builder of that size get. */
  resourceSizes: z.record(k8sName, z.strictObject({ label: z.string().min(1).max(80), sandbox: resources, builder: resources })),
  warmCount: z.strictObject({ min: z.number().int().min(0), max: z.number().int().min(0).max(50) }),
  /** The "package managers" choice of the internet setting: exact host names, no wildcard. */
  packageManagerDomains: z.array(dnsName),
  /** Hosts no environment's site list may hold (and none of their subdomains): git goes through the gateway only. */
  refusedInternetHosts: z.array(dnsName).min(1),
});

const service = z.strictObject({
  /** Every name the sandbox calls this service by; each gets the fixed address in the pod's hosts file. */
  hostnames: z.array(dnsName).min(1),
  address: ipv4,
  port,
});

const gitHost = z
  .strictObject({
    /** Host and user the builder's clone connects to over SSH. */
    sshHost: dnsName,
    /** That host's address. A builder has no DNS: it gets this one line in its hosts file, and the fixed builder rule opens this one address. */
    address: ipv4,
    sshUser: z.string().regex(/^[a-z_][a-z0-9_-]{0,31}$/),
    /** The Secret that holds this host's read key (its NAME; the value never leaves the cluster). */
    secretName: k8sName,
    privateKeyItem: z.string().regex(/^[A-Za-z0-9._-]{1,253}$/),
    /** The host's public keys: an item of the same Secret, or the lines themselves (they are public). */
    knownHostsItem: z.string().regex(/^[A-Za-z0-9._-]{1,253}$/).optional(),
    knownHosts: z.array(z.string().regex(/^[\x20-\x7e]{1,2000}$/)).optional(),
  })
  .refine((host) => Boolean(host.knownHostsItem) || (host.knownHosts?.length ?? 0) > 0, {
    message: "needs knownHostsItem or knownHosts: a builder never accepts a host key it was not given",
  });

const clusterSchema = z.strictObject({
  namespace: k8sName,
  storageClass: k8sName,
  snapshotClass: k8sName,
  nodePool: k8sName,
  /** The runtime class every generated pod names. A pod with none runs with the node's plain runtime. */
  runtimeClass: k8sName,
  /**
   * Names no request may take: the environments that already have a folder in the deploy repo but
   * no profile here. (An environment with a profile is refused through its profile's template.)
   * An empty list is a statement that there are none.
   */
  reservedNames: z.array(k8sName),
  /** Folder of the deploy repo the files are added to; only used in the notes file. */
  deployFolder: z.string().regex(/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/),
  /** id (as in lists.images) → the image, by digest. */
  images: z.record(k8sName, imageByDigest),
  /** Seconds a build may run before the cluster stops it. */
  buildTimeoutSeconds: z.number().int().min(60).max(86_400),
  /** Git host as it stands on a repo list (e.g. "github.com") → how a builder clones from it. */
  gitHosts: z.record(dnsName, gitHost),
  /** The ConfigMap a sandbox reads its git settings from (they send every git command to the gateway). */
  gitGatewayConfigMap: k8sName,
  services: z.strictObject({
    gitGateway: service,
    npmMirror: service,
    proxy: z.strictObject({
      hostnames: z.array(dnsName).min(1),
      address: ipv4,
      /** Labels of the proxy's pods: the per-environment network add-on opens one port to them. */
      podLabels: z
        .record(z.string().regex(/^[A-Za-z0-9._/-]{1,253}$/), z.string().regex(/^[A-Za-z0-9._-]{1,63}$/))
        .refine((labels) => Object.keys(labels).length > 0, "needs at least one label: with none, the add-on would open its port to every pod in the namespace"),
    }),
  }),
  /** The ports the proxy may be given, one per environment. */
  proxyPorts: z
    .strictObject({ from: port, to: port })
    .refine((range) => range.from <= range.to, { message: "from must not be above to" }),
});

export type SandboxEnvironmentLists = z.infer<typeof listsSchema>;
export type SandboxEnvironmentCluster = z.infer<typeof clusterSchema>;
export type ResourceSize = z.infer<typeof resources>;

export interface SandboxEnvironmentPlatform {
  /** null with `listProblems` set: the form cannot be offered. */
  lists: SandboxEnvironmentLists | null;
  listProblems: string[];
  /** null with `clusterProblems` set: requests can be made and read, files cannot be generated. */
  cluster: SandboxEnvironmentCluster | null;
  clusterProblems: string[];
}

function problemsOf(error: z.ZodError, part: string): string[] {
  return error.issues.map((issue) => `${[part, ...issue.path].join(".")}: ${issue.message}`);
}

/** Checks a platform file's content. Never throws: every problem is a line a person can act on. */
export function parseSandboxEnvironmentPlatform(input: unknown): SandboxEnvironmentPlatform {
  const root = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const lists = listsSchema.safeParse(root["lists"]);
  const cluster = clusterSchema.safeParse(root["cluster"]);
  const result: SandboxEnvironmentPlatform = {
    lists: lists.success ? lists.data : null,
    listProblems: lists.success ? [] : problemsOf(lists.error, "lists"),
    cluster: cluster.success ? cluster.data : null,
    clusterProblems: cluster.success ? [] : problemsOf(cluster.error, "cluster"),
  };
  // every image the form offers must exist in the cluster part, or a request could pick one that cannot be generated
  if (result.lists && result.cluster) {
    const missing = Object.keys(result.lists.images).filter((id) => !Object.hasOwn(result.cluster!.images, id));
    if (missing.length > 0) {
      result.clusterProblems = missing.map((id) => `cluster.images.${id}: the form offers this image but it has no digest here`);
      result.cluster = null;
    }
  }
  return result;
}

// The image COPYs claw-deployments/kata-infra (see lib/sandbox-templates.ts); the private deploy repo overlays this file.
const DEFAULT_PLATFORM_FILE = fileURLToPath(
  new URL("../../../../../../claw-deployments/kata-infra/generated-environments/platform.json", import.meta.url),
);

export function sandboxEnvironmentPlatformFile(): string {
  return process.env["SANDBOX_ENVIRONMENT_PLATFORM_FILE"]?.trim() || DEFAULT_PLATFORM_FILE;
}

/** Reads the platform file as it is now. Read per request: it is small, and an operator's fix needs no restart. */
export async function loadSandboxEnvironmentPlatform(file = sandboxEnvironmentPlatformFile()): Promise<SandboxEnvironmentPlatform> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    const problem = "the platform file for generated sandbox environments could not be read";
    return { lists: null, listProblems: [problem], cluster: null, clusterProblems: [problem] };
  }
  try {
    return parseSandboxEnvironmentPlatform(JSON.parse(raw));
  } catch {
    const problem = "the platform file for generated sandbox environments is not valid JSON";
    return { lists: null, listProblems: [problem], cluster: null, clusterProblems: [problem] };
  }
}
