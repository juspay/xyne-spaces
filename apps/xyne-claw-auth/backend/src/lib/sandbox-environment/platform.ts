import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { isGatewayOrg } from "xyne-claw-shared/sandbox-env/repo-orgs";
import { z } from "zod";

/**
 * The values a generated sandbox environment takes from the platform and never
 * from a person: where things run, which images and sizes exist, the fixed
 * addresses of the two services a sandbox may reach.
 *
 * They live in one JSON file that ships next to the deploy files
 * (claw-deployments/kata-infra/generated-environments/platform.json; the
 * private deploy repo overlays it). The file has two parts, checked apart:
 *
 *  - `lists`: what the request form offers (image names, disk sizes, CPU and
 *    memory sizes, the warm count range). Enough to fill in and submit a request.
 *  - `cluster`: what only the cluster's operator knows (namespace, storage
 *    class, machines, each image, the git hosts the git gateway serves and the
 *    orgs whose token it already has, how a builder clones from each git host
 *    and the NAME of the Secret with its key, where the proxy and the gateway
 *    are). It holds no key.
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
/** A name with a dot that is not an address: its last part starts with a letter. */
const DOMAIN_NAME = /\.[a-z][a-z0-9-]*$/;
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

/** `domain` is `host` or one of its subdomains. */
const isAtOrUnder = (domain: string, host: string): boolean => domain === host || domain.endsWith(`.${host}`);

const listsSchema = z.strictObject({
  /** id → the name the form shows. The image itself is in cluster.images. */
  images: z.record(k8sName, z.strictObject({ label: z.string().min(1).max(80) })),
  diskSizes: z.array(diskQuantity).min(1),
  /** id → the name the form shows, and what a sandbox and a builder of that size get. */
  resourceSizes: z.record(k8sName, z.strictObject({ label: z.string().min(1).max(80), sandbox: resources, builder: resources })),
  warmCount: z.strictObject({ min: z.number().int().min(0), max: z.number().int().min(0).max(50) }),
  /** What the deploy repo fills in: "word" for "{word}", "word:" for "{word:key}". What a person types may not hold one. */
  placeholderWords: z.array(z.string().regex(/^[a-z_]+:?$/, 'must be "word" or "word:"')),
});

/** The one port the proxy lets a builder's ssh connect to (its rule: CONNECT, to port 443). */
export const BUILDER_SSH_PORT = 443;
const clawOrgId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "must be an organization's id");
/**
 * How a builder's clone step reaches one git host over ssh, and which key each Claw org's builders use there. The key
 * itself is in the cluster, in the Secret named here; it is in no file claw-auth reads or writes.
 */
const builderGitHost = z
  .strictObject({
    /** The name ssh connects to ("ssh.github.com"): the one git host its builder may reach, never a sandbox. */
    sshHost: dnsName.regex(DOMAIN_NAME, "must be a site name with at least one dot"),
    sshPort: z.literal(BUILDER_SSH_PORT, { error: `must be ${BUILDER_SSH_PORT}: the proxy lets a builder connect to no other port` }),
    sshUser: z.string().regex(/^[a-z_][a-z0-9_-]{0,31}$/, "must be a user name"),
    /**
     * Each Claw org's own key, by the org's id (claw-auth's organization id): the Secret in the sandboxes' namespace that
     * holds it, and its item there. Names, never the key. A key reads what its owner can read, so it clones for that org
     * only: an org that is not here can't have an environment built from this host. Empty: no org can.
     */
    keys: z.record(
      clawOrgId,
      z.strictObject({ secretName: k8sName, privateKeyItem: z.string().regex(/^[-._a-zA-Z0-9]{1,253}$/, "must be the name of an item of the Secret") }),
    ),
    /** The host's public keys, as lines of a known_hosts file. A host that shows any other key is refused. */
    knownHosts: z.array(z.string()).min(1),
  })
  .superRefine((host, context) => {
    host.knownHosts.forEach((line, index) => {
      const [name, type = "", key = "", ...more] = line.split(" ");
      if (name !== `[${host.sshHost}]:${host.sshPort}` || !/^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521))$/.test(type) || !/^AAAA[A-Za-z0-9+/]{20,2000}={0,2}$/.test(key) || more.length > 0) {
        context.addIssue({ code: "custom", path: ["knownHosts", index], message: `must be "[${host.sshHost}]:${host.sshPort} <key type> <public key>"` });
      }
    });
  });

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
   * The label every generated pod carries with its network class (generate.ts POD_NETWORKS). The cluster's own rules
   * pick pods by it: the class decides which port of the gatekeeper a pod may call, and a pod without it may look names up.
   */
  egressLabel: labelKey,
  /**
   * Names no request may take: the environments that already have files in the deploy repo but
   * no profile here. (An environment with a profile is refused through its profile's template.)
   * An empty list is a statement that there are none.
   */
  reservedNames: z.array(k8sName),
  /** Folder of the deploy repo that holds the units (bake, golden); only used in the notes file. */
  deployFolder: z.string().regex(/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/),
  /** id (as in lists.images) → the image. */
  images: z.record(k8sName, image),
  /** Seconds a build may run before the cluster stops it. */
  buildTimeoutSeconds: z.number().int().min(60).max(86_400),
  /**
   * The git hosts the git gateway serves, as they stand on a repo list (e.g. "github.com"): a sandbox's git goes to
   * the gateway and nowhere else.
   */
  gatewayGitHosts: z.array(dnsName).min(1),
  /**
   * The git orgs whose token an operator put on the git gateway by hand, as "<host>/<org>" (a GitHub owner, or a
   * Bitbucket project key), each on one of gatewayGitHosts. They are gatewayLoginsClawOrg's only. A request with
   * repositories of any other org must bring a token for it, unless the vault already holds one for the Claw org that
   * asks. Required: an empty list is a statement that there are none.
   */
  gatewayOrgsSetUpByHand: z.array(z.string().refine(isGatewayOrg, 'must be "<host>/<org>": a GitHub owner on github.com, or a Bitbucket project key, in lower case')),
  /**
   * The Claw org (claw-auth's organization id) the logins set up by hand are for: the gateway uses them for its sandboxes
   * and no other's. The same value as the gateway's GIT_GATEWAY_LOGINS_CLAW_ORG. Needed when gatewayOrgsSetUpByHand
   * names any.
   */
  gatewayLoginsClawOrg: clawOrgId.optional(),
  /**
   * How a builder clones from each git host, by the host as it stands on gatewayGitHosts. A builder fills a disk before
   * any sandbox exists, so it does not go through the gateway: its clone step, and nothing else, gets a git key, its own
   * Claw org's. A request with a repository on a host its org has no key for is refused. Required: an empty one says
   * there are none.
   */
  builderGitHosts: z.record(dnsName, builderGitHost),
  /**
   * The git gateway's CA certificate (public) in the sandbox namespace. The gateway is HTTPS only, with a
   * certificate from its own CA for its address; a sandbox trusts that CA for git and no other.
   */
  gitGatewayCa: z.strictObject({ configMap: k8sName, key: z.string().regex(/^[-._a-zA-Z0-9]{1,253}$/) }),
  services: z.strictObject({
    gitGateway: z.strictObject({ address, port }),
    /** The gatekeeper. Its ports and the sites each lets through are its own config's, and no value here. */
    proxy: z.strictObject({ address }),
  }),
});

export type SandboxEnvironmentLists = z.infer<typeof listsSchema>;
export type SandboxEnvironmentCluster = z.infer<typeof clusterSchema>;
export type ResourceSize = z.infer<typeof resources>;

/** How one Claw org's builders clone from one git host: the host, and that org's own key. */
export type BuilderGitHost = Omit<z.infer<typeof builderGitHost>, "keys"> & z.infer<typeof builderGitHost>["keys"][string];

/**
 * The cluster's values as one Claw org has them: builderGitHosts holds only the hosts it has a builder key for, with that
 * key's place. All that makes or checks an environment's files takes these, so no other org's key can get into them.
 */
export type OrgCluster = Omit<SandboxEnvironmentCluster, "builderGitHosts"> & { clawOrg: string; builderGitHosts: Record<string, BuilderGitHost> };

export function clusterFor(cluster: SandboxEnvironmentCluster, clawOrg: string): OrgCluster {
  const builderGitHosts = Object.fromEntries(
    Object.entries(cluster.builderGitHosts).flatMap(([host, { keys, ...reached }]) => (Object.hasOwn(keys, clawOrg) ? [[host, { ...reached, ...keys[clawOrg]! }]] : [])),
  );
  return { ...cluster, clawOrg, builderGitHosts };
}

/** The git orgs whose token an operator set up on the gateway by hand for this Claw org: none for any other. */
export const orgsSetUpByHand = (cluster: SandboxEnvironmentCluster | null, clawOrg: string): readonly string[] =>
  cluster && cluster.gatewayLoginsClawOrg === clawOrg ? cluster.gatewayOrgsSetUpByHand : [];

export interface SandboxEnvironmentPlatform {
  /** null with `listProblems` set: the form cannot be offered. */
  lists: SandboxEnvironmentLists | null;
  listProblems: string[];
  /** null with `clusterProblems` set: requests can be made and read, files cannot be generated. */
  cluster: SandboxEnvironmentCluster | null;
  clusterProblems: string[];
}

/** The Secrets with a builder key that are named for more than one Claw org. */
function secretsOfTwoOrgs(cluster: SandboxEnvironmentCluster): string[] {
  const orgsOf = new Map<string, Set<string>>();
  for (const { keys } of Object.values(cluster.builderGitHosts)) {
    for (const [clawOrg, { secretName }] of Object.entries(keys)) orgsOf.set(secretName, (orgsOf.get(secretName) ?? new Set()).add(clawOrg));
  }
  return [...orgsOf].flatMap(([secret, orgs]) => (orgs.size > 1 ? [secret] : []));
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
      // an org's token is of use only on a host the gateway serves
      ...cluster.gatewayOrgsSetUpByHand
        .filter((org) => !cluster.gatewayGitHosts.includes(org.slice(0, org.indexOf("/"))))
        .map((org) => `cluster.gatewayOrgsSetUpByHand: ${org} is not on a host of gatewayGitHosts`),
      // whose logins these are: without it they would count for every org
      ...(cluster.gatewayOrgsSetUpByHand.length > 0 && !cluster.gatewayLoginsClawOrg ? ["cluster.gatewayLoginsClawOrg: name the Claw org the logins set up by hand are for"] : []),
      ...Object.entries(cluster.builderGitHosts).flatMap(([host, { sshHost }]) => [
        // a disk cloned from a host the gateway does not serve would give sandboxes whose git reaches nothing
        ...(cluster.gatewayGitHosts.includes(host) ? [] : [`cluster.builderGitHosts.${host}: the git gateway does not serve this host (gatewayGitHosts)`]),
        // the key of one host is never shown to another
        ...(isAtOrUnder(sshHost, host) ? [] : [`cluster.builderGitHosts.${host}.sshHost: must be ${host} or a name under it`]),
      ]),
      // a Secret holds one org's key: named for two, one would clone with the other's
      ...secretsOfTwoOrgs(cluster).map((secret) => `cluster.builderGitHosts: Secret ${secret} is named for two organizations; each needs a Secret of its own`),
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
