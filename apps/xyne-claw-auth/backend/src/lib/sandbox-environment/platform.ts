import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { GIT_BUILD_NOTE_MAX_LIFETIME_SECONDS } from "xyne-claw-shared";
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
 *    memory sizes, the warm count range, the package-manager domains) and what
 *    it refuses. Enough to fill in and submit a request.
 *  - `cluster`: what only the cluster's operator knows (namespace, storage
 *    class, machines, each image, the git hosts the git gateway serves, how
 *    long a builder's build note works, where the proxy and the gateway are).
 *    Needed to GENERATE files. When a value is missing nothing is generated
 *    and the caller is told which one: there is no default address or image a
 *    file could silently carry.
 *
 * A deploy repo may fill in values itself when a file is applied, written as
 * "{word}" or "{word:key}" (an address as "{name:gateway_ip}"). The machines,
 * the images and the service addresses may be given that way, so the real
 * values never have to leave that repo. Nothing a person typed may hold one.
 */

/** A value the deploy repo fills in when a file is applied. */
export const PLACEHOLDER_PATTERN = /\{([a-z_]+)(?::[a-z0-9_-]+)*\}/g;
const ONE_PLACEHOLDER = /^\{[a-z_]+(?::[a-z0-9_-]+)*\}$/;

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const address = z.string().refine((value) => IPV4.test(value) || ONE_PLACEHOLDER.test(value), 'must be an IPv4 address, or one the deploy repo fills in ("{name:key}")');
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
/**
 * An image named by its digest (a tag in front of it may stay): a tag can be pushed again with other content, a
 * digest cannot. Or a path that ends in a placeholder: then the deploy repo holds the image's name, tag and digest,
 * and the cluster's own rule on images refuses one without a digest.
 */
export const IMAGE_BY_DIGEST = /^[a-z0-9][a-zA-Z0-9._/:-]{0,200}@sha256:[a-f0-9]{64}$/;
export const IMAGE_FROM_DEPLOY_REPO = /^[a-z0-9][a-z0-9.-]{0,100}(?:\/(?:[a-z0-9][a-z0-9._-]{0,100}|\{[a-z_]+(?::[a-z0-9_-]+)*\})){0,6}\/\{[a-z_]+:[a-z0-9_-]+\}$/;
const image = z
  .string()
  .refine((value) => IMAGE_BY_DIGEST.test(value) || IMAGE_FROM_DEPLOY_REPO.test(value), "must name the image by digest (…@sha256:<64 hex>), not by a tag; or end in a value the deploy repo fills in");

const resources = z
  .strictObject({
    requests: z.strictObject({ cpu: quantity, memory: quantity, "ephemeral-storage": diskQuantity }),
    // The last one is what a pod may write outside its own disk. That space is the node's: without a limit one pod can
    // fill it, and the node then puts its neighbours out.
    limits: z.strictObject({ cpu: quantity, memory: quantity, "ephemeral-storage": diskQuantity }),
  })
  // a sandbox is a small virtual machine that is given its whole memory limit, so the node must really have it
  .refine((size) => size.requests.memory === size.limits.memory, { message: "the memory request must equal the memory limit", path: ["requests", "memory"] });

const labelKey = z.string().regex(/^(?:[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?\/)?[A-Za-z0-9](?:[A-Za-z0-9._-]{0,61}[A-Za-z0-9])?$/, "must be a Kubernetes label key");
const LABEL_VALUE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,61}[A-Za-z0-9])?$/;
/** The labels of one service's pods. With none, a network rule would open its port to every pod of the namespace. */
const podLabels = z
  .record(labelKey, z.string().regex(LABEL_VALUE, "must be a Kubernetes label value"))
  .refine((labels) => Object.keys(labels).length > 0, "needs at least one label: with none, the rule would open its port to every pod in the namespace");

const listsSchema = z.strictObject({
  /** id → the name the form shows. The image itself is in cluster.images. */
  images: z.record(k8sName, z.strictObject({ label: z.string().min(1).max(80) })),
  diskSizes: z.array(diskQuantity).min(1),
  /** id → the name the form shows, and what a sandbox and a builder of that size get. */
  resourceSizes: z.record(k8sName, z.strictObject({ label: z.string().min(1).max(80), sandbox: resources, builder: resources })),
  warmCount: z.strictObject({ min: z.number().int().min(0), max: z.number().int().min(0).max(50) }),
  /** The "package managers" choice of the internet setting: exact host names, no wildcard. Hosts that only serve downloads. */
  packageManagerDomains: z.array(dnsName),
  /**
   * What the same choice adds for the BUILDER alone: package registries that take uploads on the address they serve
   * downloads from (npm). The disk is built from them; a sandbox, where an agent runs, never reaches them.
   */
  builderDomains: z.array(dnsName),
  /**
   * Hosts no environment's site list may hold (and none of their subdomains): the git hosts, which are reached
   * through the gateway only, and the package registries that accept uploads. A host on packageManagerDomains is
   * allowed even under one of these.
   */
  refusedInternetHosts: z.array(dnsName).min(1),
  /** What the deploy repo fills in: "word" for "{word}", "word:" for "{word:key}". What a person types may not hold one. */
  placeholderWords: z.array(z.string().regex(/^[a-z_]+:?$/, 'must be "word" or "word:"')),
});

/** Where a service is, and which pods a network rule opens its port to (the pod's own port, which may differ from the service's). */
const serviceIn = { namespace: k8sName, podLabels };
const service = z.strictObject({ address, port, podPort: port, ...serviceIn });

/** The longest a build note may work, in days: the library refuses a longer one (GIT_BUILD_NOTE_MAX_LIFETIME_SECONDS). */
const MAX_BUILD_NOTE_DAYS = Math.floor(GIT_BUILD_NOTE_MAX_LIFETIME_SECONDS / 86_400);

const clusterSchema = z.strictObject({
  namespace: k8sName,
  storageClass: k8sName,
  snapshotClass: k8sName,
  /** The runtime class every generated pod names. A pod with none runs with the node's plain runtime. */
  runtimeClass: k8sName,
  /** The machines generated pods run on, and no other. */
  scheduling: z.strictObject({
    nodeSelector: z
      .record(labelKey, z.string().refine((value) => LABEL_VALUE.test(value) || ONE_PLACEHOLDER.test(value), "must be a label value, or one the deploy repo fills in"))
      .refine((labels) => Object.keys(labels).length > 0, "needs at least one label: with none, a sandbox could run on any machine"),
    tolerations: z.array(z.strictObject({ key: labelKey, value: z.string().regex(LABEL_VALUE), effect: z.enum(["NoSchedule", "NoExecute"]) })),
  }),
  /**
   * The label every generated pod carries with its own egress class. The cluster's shared rules pick pods by it: the
   * proxy lets in only pods that have it, and a pod without it may look names up.
   */
  egressLabel: labelKey,
  /**
   * Names no request may take: the environments that already have files in the deploy repo but
   * no profile here. (An environment with a profile is refused through its profile's template.)
   * An empty list is a statement that there are none.
   */
  reservedNames: z.array(k8sName),
  /** Folder of the deploy repo that holds the units (guardrails, bake, golden); only used in the notes file. */
  deployFolder: z.string().regex(/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/),
  /** id (as in lists.images) → the image. */
  images: z.record(k8sName, image),
  /** Seconds a build may run before the cluster stops it. */
  buildTimeoutSeconds: z.number().int().min(60).max(86_400),
  /**
   * The git hosts the git gateway serves, as they stand on a repo list (e.g. "github.com"). A
   * builder fetches its repositories through the gateway, with the signed build note on its Job;
   * it holds no git key. A repository on any other host cannot be built.
   */
  gatewayGitHosts: z.array(dnsName).min(1),
  /**
   * How many days a builder's signed build note works after it is signed (at approval, or when it
   * is renewed). A disk is rebuilt by running the same builder file again, so the note must outlive
   * many builds; when it ends, the builds of that environment are refused until a renewed builder
   * file is applied. Required, with no default: it is the operator's choice.
   */
  buildNoteDays: z.number().int().min(1).max(MAX_BUILD_NOTE_DAYS),
  /**
   * The git gateway's CA certificate (public) in the sandbox namespace. The gateway is HTTPS only, with a
   * certificate from its own CA for its address; a builder and a sandbox trust that CA for git and no other.
   */
  gitGatewayCa: z.strictObject({ configMap: k8sName, key: z.string().regex(/^[-._a-zA-Z0-9]{1,253}$/) }),
  services: z.strictObject({
    /** The pods that may connect to a sandbox. Nothing may connect to a builder. */
    router: z.strictObject(serviceIn),
    gitGateway: service,
    proxy: z.strictObject({ address, ...serviceIn }),
    /** A read-only npm mirror inside the cluster. Left out when there is none: the builder then installs through the proxy. */
    npmMirror: service.optional(),
  }),
  /** The ports the proxy may be given, two per environment: one for its sandboxes, the next one for its builder. */
  proxyPorts: z
    .strictObject({ from: port, to: port })
    .refine((range) => range.from < range.to, { message: "needs at least two ports: to must be above from" }),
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
  if (result.lists) {
    const { packageManagerDomains, refusedInternetHosts } = result.lists;
    const both = packageManagerDomains.filter((domain) => refusedInternetHosts.includes(domain));
    if (both.length > 0) {
      result.listProblems = both.map((domain) => `lists.packageManagerDomains: ${domain} is also on refusedInternetHosts`);
      result.lists = null;
    }
  }
  if (result.lists && result.cluster) {
    const { images, placeholderWords } = result.lists;
    const cluster = result.cluster;
    result.clusterProblems = [
      // every image the form offers must exist in the cluster part, or a request could pick one that cannot be generated
      ...Object.keys(images)
        .filter((id) => !Object.hasOwn(cluster.images, id))
        .map((id) => `cluster.images.${id}: the form offers this image but it is not named here`),
      // a word used here and not listed would not be refused in what a person types
      ...[...new Set([...JSON.stringify(cluster).matchAll(PLACEHOLDER_PATTERN)].map((match) => (match[0].includes(":") ? `${match[1]}:` : match[1]!)))]
        .filter((word) => !placeholderWords.includes(word))
        .map((word) => `lists.placeholderWords: the cluster part uses "{${word}…}" but "${word}" is not on this list`),
    ];
    if (result.clusterProblems.length > 0) result.cluster = null;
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
