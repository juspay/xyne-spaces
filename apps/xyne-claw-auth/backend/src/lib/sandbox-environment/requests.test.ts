import { beforeEach, describe, expect, it } from "vitest";
import { templateRuleProblem } from "xyne-claw-shared";
import { parseSandboxEnvironmentPlatform } from "./platform.js";
import {
  approveRequest,
  approvedFiles,
  listRequests,
  nextProxyPort,
  rejectRequest,
  requestDetail,
  submitRequest,
  verifyFiles,
  type RequestRow,
  type RequestStore,
} from "./requests.js";
import { generatedRowChangeProblem, parseRepoSetupConfigForSave, templateDiskRecordFromRows } from "../sandbox-repo-configs.js";
import { TEST_PLATFORM_FILE, testSettings } from "./test-fixtures.js";

const PLATFORM = parseSandboxEnvironmentPlatform(TEST_PLATFORM_FILE);
const NO_CLUSTER = parseSandboxEnvironmentPlatform({ lists: TEST_PLATFORM_FILE.lists, cluster: null });

interface LiveRow {
  key: string;
  config: unknown;
  enabled: boolean;
  workspaceId: string | null;
  approvedRequestId: string | null;
  approvedConfig?: unknown;
  filesFingerprint: string;
  createdByUserId: string;
  updatedByUserId: string;
}

/** The request table and the live table, in memory. `approve` is all-or-nothing, like the real transaction. */
function memoryStore() {
  const requests: RequestRow[] = [];
  const live: LiveRow[] = [];
  let next = 1;
  const store: RequestStore = {
    find: async (id) => requests.find((row) => row.id === id) ?? null,
    list: async (status) => requests.filter((row) => !status || row.status === status).reverse(),
    create: async (data) => {
      const row = {
        id: `req-${next++}`,
        key: data.key,
        workspaceId: data.workspaceId,
        fields: JSON.parse(JSON.stringify(data.fields)),
        status: "pending",
        requestedByUserId: data.requestedByUserId,
        reviewedByUserId: null,
        reviewedAt: null,
        reviewNote: null,
        proxyPort: null,
        files: null,
        filesFingerprint: null,
        createdAt: new Date("2026-12-14T10:00:00Z"),
        updatedAt: new Date("2026-12-14T10:00:00Z"),
      } as RequestRow;
      requests.push(row);
      return row;
    },
    activeForKey: async (key) => requests.find((row) => row.key === key && row.status !== "rejected") ?? null,
    usedProxyPorts: async () => requests.flatMap((row) => (row.proxyPort === null ? [] : [row.proxyPort])),
    reject: async (id, reviewerId, note) => {
      const row = requests.find((entry) => entry.id === id && entry.status === "pending");
      if (!row) return false;
      Object.assign(row, { status: "rejected", reviewedByUserId: reviewerId, reviewedAt: new Date("2026-12-14T11:00:00Z"), reviewNote: note });
      return true;
    },
    approve: async (input) => {
      const row = requests.find((entry) => entry.id === input.id && entry.status === "pending");
      if (!row) return false;
      if (live.some((entry) => entry.key === input.key)) throw new Error("unique key");
      Object.assign(row, {
        status: "approved",
        reviewedByUserId: input.reviewerId,
        reviewedAt: new Date("2026-12-14T11:00:00Z"),
        proxyPort: input.proxyPort,
        files: JSON.parse(JSON.stringify(input.files)),
        filesFingerprint: input.filesFingerprint,
      });
      live.push({
        key: input.key,
        config: JSON.parse(JSON.stringify(input.config)),
        enabled: true,
        workspaceId: input.workspaceId,
        approvedRequestId: input.id,
        approvedConfig: JSON.parse(JSON.stringify(input.config)),
        filesFingerprint: input.filesFingerprint,
        createdByUserId: input.requestedByUserId,
        updatedByUserId: input.reviewerId,
      });
      return true;
    },
    people: async (ids) => ids.filter((id) => id !== "ghost").map((id) => ({ id, name: `Name of ${id}`, email: `${id}@example.com` })),
    profiles: async () => live.map((row) => ({ key: row.key, template: (row.config as { template?: string }).template ?? null })),
    // the real record: the code's profiles plus the rows, read the way the signer reads them
    diskRecord: async () => templateDiskRecordFromRows(live),
  };
  return { store, requests, live };
}

describe("sandbox environment requests", () => {
  let db: ReturnType<typeof memoryStore>;
  beforeEach(() => {
    db = memoryStore();
  });

  it("saves a submit as a pending request and leaves the live table alone", async () => {
    const first = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    await submitRequest(db.store, PLATFORM, "asker", testSettings({ name: "acme-api" }));
    await submitRequest(db.store, PLATFORM, "other", testSettings({ name: "acme-docs" }));
    expect(first).toMatchObject({ name: "acme-web", status: "pending", workspaceId: "ws_1", files: null, proxyPort: null });
    expect(first.requestedBy).toEqual({ id: "asker", name: "Name of asker", email: "asker@example.com" });
    expect(db.requests).toHaveLength(3);
    expect(db.live).toEqual([]);
  });

  it("can be submitted before the cluster values are filled in, but not approved", async () => {
    const request = await submitRequest(db.store, NO_CLUSTER, "asker", testSettings());
    const detail = await requestDetail(db.store, NO_CLUSTER, request.id);
    expect(detail.preview).toMatchObject({ ok: false });
    await expect(approveRequest(db.store, NO_CLUSTER, "admin", request.id)).rejects.toThrow("cluster values");
    expect(db.live).toEqual([]);
    expect(db.requests[0]!.status).toBe("pending");
  });

  it("refuses settings that break a rule, and saves nothing", async () => {
    await expect(submitRequest(db.store, PLATFORM, "asker", { ...testSettings(), namespace: "kube-system" })).rejects.toThrow("Unrecognized key");
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings({ env: [{ name: "HTTPS_PROXY", value: "x" }] }))).rejects.toThrow("kept for the platform");
    await expect(submitRequest(db.store, PLATFORM, "asker", undefined)).rejects.toThrow();
    expect(db.requests).toEqual([]);
  });

  it("refuses a name that is taken: by a waiting request, by an approved one, by a live row", async () => {
    const first = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    await expect(submitRequest(db.store, PLATFORM, "other", testSettings())).rejects.toThrow('a request for "acme-web" is already waiting for review');
    await approveRequest(db.store, PLATFORM, "admin", first.id);
    await expect(submitRequest(db.store, PLATFORM, "other", testSettings())).rejects.toThrow('an environment named "acme-web" already exists');
  });

  it("frees the name when a request is rejected, and writes nothing else", async () => {
    const first = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    const rejected = await rejectRequest(db.store, "admin", first.id, "  use the shared environment  ");
    expect(rejected).toMatchObject({ status: "rejected", reviewNote: "use the shared environment", files: null });
    expect(rejected.reviewedBy).toEqual({ id: "admin", name: "Name of admin", email: "admin@example.com" });
    expect(db.live).toEqual([]);
    await expect(approveRequest(db.store, PLATFORM, "admin", first.id)).rejects.toThrow("Request is rejected, not pending");
    await expect(rejectRequest(db.store, "admin", first.id, null)).rejects.toThrow("not pending");
    expect((await submitRequest(db.store, PLATFORM, "asker", testSettings())).status).toBe("pending");
    expect(db.live).toEqual([]);
  });

  it("approves by id: writes the live row, keeps the files, and gives the port", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    const preview = (await requestDetail(db.store, PLATFORM, request.id)).preview;
    const approved = await approveRequest(db.store, PLATFORM, "admin", request.id);

    expect(approved).toMatchObject({ status: "approved", proxyPort: 3200 });
    expect(approved.files!.map((file) => file.path)).toContain("acme-web/05-sandbox-template-acme-web.yaml");
    // the saved copy is the one that was shown before approval: same request, same fingerprint, same bytes
    expect(preview).toMatchObject({ ok: true, fingerprint: approved.filesFingerprint });
    const { files } = await approvedFiles(db.store, request.id);
    expect(preview).toMatchObject({ files });

    expect(db.live).toHaveLength(1);
    expect(db.live[0]).toMatchObject({
      key: "acme-web",
      workspaceId: "ws_1",
      approvedRequestId: request.id,
      filesFingerprint: approved.filesFingerprint,
      createdByUserId: "asker",
      updatedByUserId: "admin",
    });
    expect(db.live[0]!.config).toMatchObject({ template: "acme-web-workspace-template", repoUrl: "ssh://git@ssh.git.example.net/acme/web.git" });
    expect(db.live[0]!.config).not.toHaveProperty("workspaceId");
    expect((await requestDetail(db.store, PLATFORM, request.id)).preview).toBeNull();
  });

  it("does not approve twice", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    await approveRequest(db.store, PLATFORM, "admin", request.id);
    await expect(approveRequest(db.store, PLATFORM, "admin", request.id)).rejects.toThrow("Request is approved, not pending");
    expect(db.live).toHaveLength(1);
  });

  it("checks the saved settings again at approval", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    // the row changed after it was submitted (it should not be able to; approval does not rely on that)
    (db.requests[0]!.fields as Record<string, unknown>)["env"] = [{ name: "GIT_CONFIG_COUNT", value: "0" }];
    await expect(approveRequest(db.store, PLATFORM, "admin", request.id)).rejects.toThrow("kept for the platform");
    (db.requests[0]!.fields as Record<string, unknown>)["env"] = [];
    (db.requests[0]!.fields as Record<string, unknown>)["name"] = "other-name";
    await expect(approveRequest(db.store, PLATFORM, "admin", request.id)).rejects.toThrow("does not match its own settings");
    expect(db.live).toEqual([]);
    expect(db.requests[0]!.status).toBe("pending");
  });

  it("gives each environment its own proxy port, and none to one without internet", async () => {
    const a = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    const b = await submitRequest(db.store, PLATFORM, "asker", testSettings({ name: "acme-api" }));
    const c = await submitRequest(db.store, PLATFORM, "asker", testSettings({ name: "acme-docs", internet: { packageManagers: false, domains: [] } }));
    expect((await approveRequest(db.store, PLATFORM, "admin", a.id)).proxyPort).toBe(3200);
    expect((await approveRequest(db.store, PLATFORM, "admin", b.id)).proxyPort).toBe(3201);
    const offline = await approveRequest(db.store, PLATFORM, "admin", c.id);
    expect(offline.proxyPort).toBeNull();
    expect(offline.files!.map((file) => file.path).some((path) => path.includes("egress-proxy"))).toBe(false);
    expect(nextProxyPort({ from: 1, to: 2 }, [1, 2])).toBeNull();
  });

  it("refuses an approval when no key is on record for a repository's git host", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings({ repos: [{ url: "https://gitlab.example.org/acme/web.git", branch: "main" }] }));
    await expect(approveRequest(db.store, PLATFORM, "admin", request.id)).rejects.toThrow("no git key is on record for gitlab.example.org");
    expect(db.live).toEqual([]);
  });

  it("gives files only for an approved request", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    await expect(approvedFiles(db.store, request.id)).rejects.toThrow("only an approved request");
    await expect(approvedFiles(db.store, "nope")).rejects.toThrow("Request not found");
    await expect(requestDetail(db.store, PLATFORM, "nope")).rejects.toThrow("Request not found");
  });

  it("lists requests newest first with who asked, also when that person is gone", async () => {
    await submitRequest(db.store, PLATFORM, "asker", testSettings());
    await submitRequest(db.store, PLATFORM, "ghost", testSettings({ name: "acme-api" }));
    const list = await listRequests(db.store);
    expect(list.map((entry) => entry.name)).toEqual(["acme-api", "acme-web"]);
    expect(list[0]!.requestedBy).toEqual({ id: "ghost", name: null, email: null });
    expect(await listRequests(db.store, "approved")).toEqual([]);
  });
});

describe("the security rules of a request", () => {
  let db: ReturnType<typeof memoryStore>;
  beforeEach(() => {
    db = memoryStore();
  });
  const liveRow = (key: string, template: string, workspaceId: string | null = "ws_other"): LiveRow => ({
    key,
    config: { slug: `${key}-setup`, name: key, template, repoUrl: "https://github.com/other-org/other.git", steps: [] },
    enabled: true,
    workspaceId,
    approvedRequestId: null,
    filesFingerprint: "",
    createdByUserId: "someone",
    updatedByUserId: "someone",
  });
  // built here so that no line of this file looks like a real token
  const tokenLike = ["gh", "p_"].join("") + "b".repeat(30);

  it("a name is taken once, across every workspace: an existing folder, a template that holds no code, another environment's template or a copy of it", async () => {
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings({ name: "legacy-app" }))).rejects.toThrow("already has a folder in the deploy repo");
    // "kata" would name its template kata-workspace-template: the plain one, which any sandbox with no profile may start on
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings({ name: "kata" }))).rejects.toThrow("holds no code");
    db.live.push(liveRow("their-profile", "acme-web-workspace-template"));
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings())).rejects.toThrow("the template of an existing environment");
    db.live.length = 0;
    db.live.push(liveRow("their-copy", "acme-web-workspace-template-b", null));
    await expect(submitRequest(db.store, PLATFORM, "asker", testSettings())).rejects.toThrow("or a copy of it");
    expect(db.requests).toEqual([]);
  });

  it.each(["lotus", "lamf", "agent-workspace", "video-studio", "generated-environments", "euler", "upi", "credit", "xyne-cli", "hyperswitch"])(
    "refuses %s: an environment set up by hand, a folder in the deploy repo, or a template that has rotation copies",
    async (name) => {
      await expect(submitRequest(db.store, PLATFORM, "asker", testSettings({ name }))).rejects.toThrow(`"${name}"`);
      expect(db.requests).toEqual([]);
    },
  );

  it("checks the name again at approval: a name taken while the request waited is not approved", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    db.live.push(liveRow("late", "acme-web-workspace-template"));
    await expect(approveRequest(db.store, PLATFORM, "admin", request.id)).rejects.toThrow("the template of an existing environment");
    expect(db.requests[0]!.status).toBe("pending");
    expect(db.live).toHaveLength(1);
  });

  it("an approved environment is the record for its own template, so its list can be signed", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    await approveRequest(db.store, PLATFORM, "admin", request.id);
    const record = templateDiskRecordFromRows(db.live, {});
    expect(Object.keys(record)).toEqual(["acme-web (approved request)"]);
    // what the signer runs for a run on this profile
    expect(templateRuleProblem(record, db.live[0]!.config as never, "acme-web")).toBeNull();
  });

  it("another profile cannot use that template without listing everything on its disk", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    await approveRequest(db.store, PLATFORM, "admin", request.id);
    const record = templateDiskRecordFromRows(db.live, {});
    const theirs = { slug: "theirs-setup", name: "Theirs", template: "acme-web-workspace-template", repoUrl: "https://github.com/other-org/other.git", steps: [] };
    const problem = templateRuleProblem(record, theirs, "theirs");
    expect(problem).toContain("not on this profile's list");
    expect(problem).toContain("github.com/acme-org/shared-lib");
  });

  it("a save that drops a repository from an approved environment is refused twice over", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    await approveRequest(db.store, PLATFORM, "admin", request.id);
    const row = db.live[0]!;
    const { auxRepos: _dropped, ...smaller } = row.config as Record<string, unknown>;
    // the save check, with the row being saved left out as both save routes leave it out
    const save = parseRepoSetupConfigForSave(smaller, "acme-web", templateDiskRecordFromRows(db.live, {}, "acme-web"));
    expect(save).toMatchObject({ ok: false });
    expect(save.ok ? "" : save.error).toContain("github.com/acme-org/shared-lib");
    // and the rule both save routes ask first
    expect(generatedRowChangeProblem(row, smaller)).toContain("generated from an approved request");
    expect(generatedRowChangeProblem(row, JSON.parse(JSON.stringify(row.config)))).toBeNull();
    expect(generatedRowChangeProblem(row, Object.fromEntries(Object.entries(row.config as object).reverse()))).toBeNull();
    expect(generatedRowChangeProblem({ ...row, approvedRequestId: null }, smaller)).toBeNull();
  });

  it("an approved row puts only its own derived template on record, and only what was approved", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    await approveRequest(db.store, PLATFORM, "admin", request.id);
    const row = db.live[0]!;
    // the live settings do not count: a row edited by some other way does not change what its disk is held to
    const edited = { ...row, config: { ...(row.config as object), repoUrl: "https://github.com/other-org/other.git", auxRepos: [] } };
    expect(templateDiskRecordFromRows([edited], {})).toEqual(templateDiskRecordFromRows([row], {}));
    // a record that names another environment's template is no record at all
    const foreign = { ...row, approvedConfig: { ...(row.approvedConfig as object), template: "lotus-workspace-template" } };
    expect(templateDiskRecordFromRows([foreign], {})).toEqual({});
    expect(templateDiskRecordFromRows([{ ...row, approvedConfig: null }], {})).toEqual({});
    // a workspace's own row that no approval wrote is still never part of the record
    expect(templateDiskRecordFromRows([liveRow("mine", "acme-web-workspace-template", "ws_1")], {})).toEqual({});
  });

  it("a set that fails the checklist is not shown as approvable and is never saved", async () => {
    // a git host that the form's own list of refused sites does not name: the settings pass, the checklist does not
    const platform = parseSandboxEnvironmentPlatform({
      lists: TEST_PLATFORM_FILE.lists,
      cluster: {
        ...TEST_PLATFORM_FILE.cluster,
        gitHosts: {
          ...TEST_PLATFORM_FILE.cluster.gitHosts,
          "code.example.org": { sshHost: "code.example.org", address: "198.51.100.9", sshUser: "git", secretName: "code-key", privateKeyItem: "key", knownHosts: ["code.example.org ssh-ed25519 AAAAexamplekeyonly"] },
        },
      },
    });
    const request = await submitRequest(db.store, platform, "asker", testSettings({ internet: { packageManagers: false, domains: ["code.example.org"] } }));
    const detail = await requestDetail(db.store, platform, request.id);
    expect(detail.preview).toMatchObject({ ok: false });
    expect(detail.preview && !detail.preview.ok ? detail.preview.problems.join("\n") : "").toContain("C6: the proxy list holds a git host");
    await expect(approveRequest(db.store, platform, "admin", request.id)).rejects.toThrow("do not pass the security checklist");
    expect(db.live).toEqual([]);
    expect(db.requests[0]).toMatchObject({ status: "pending", files: null });
  });

  it("refuses a secret in the build commands or a boot step, without repeating it", async () => {
    const inCommands = submitRequest(db.store, PLATFORM, "asker", testSettings({ extraBuildCommands: `npm config set //registry.example.org/:_authToken ${tokenLike}` }));
    await expect(inCommands).rejects.toThrow("extraBuildCommands: looks like it holds a secret");
    await expect(inCommands).rejects.not.toThrow(tokenLike);
    const inStep = submitRequest(db.store, PLATFORM, "asker", testSettings({ steps: [{ type: "run", label: "pull", cmd: `git pull ${["https://someone", "notarealpassword@example.com/x.git"].join(":")}` }] }));
    await expect(inStep).rejects.toThrow("steps.0: looks like it holds a secret");
    expect(db.requests).toEqual([]);
  });

  it("tells whether the files about to be applied are the approved ones", async () => {
    const request = await submitRequest(db.store, PLATFORM, "asker", testSettings());
    await expect(verifyFiles(db.store, request.id, [{ path: "x", sha256: "0".repeat(64) }])).rejects.toThrow("only an approved request");
    await approveRequest(db.store, PLATFORM, "admin", request.id);
    const { files } = await approvedFiles(db.store, request.id);
    const sent = files.map((file) => ({ path: file.path.slice(file.path.lastIndexOf("/") + 1), sha256: file.sha256.toUpperCase() }));

    expect(await verifyFiles(db.store, request.id, sent)).toMatchObject({ ok: true });
    // full paths work as well as bare names
    expect((await verifyFiles(db.store, request.id, files.map((file) => ({ path: `claw-deployments/kata-infra/${file.path}`, sha256: file.sha256 })))).ok).toBe(true);

    const edited = sent.map((file, index) => (index === 4 ? { ...file, sha256: "0".repeat(64) } : file));
    const afterEdit = await verifyFiles(db.store, request.id, edited);
    expect(afterEdit.ok).toBe(false);
    expect(afterEdit.files.filter((file) => file.status !== "same")).toEqual([{ file: sent[4]!.path, status: "changed" }]);

    const afterDrop = await verifyFiles(db.store, request.id, sent.slice(1));
    expect(afterDrop.files.filter((file) => file.status !== "same")).toEqual([{ file: sent[0]!.path, status: "missing" }]);

    // a file added to the folder is applied with it, so it is not "fine"
    const afterAdd = await verifyFiles(db.store, request.id, [...sent, { path: "99-open-everything.yaml", sha256: "1".repeat(64) }]);
    expect(afterAdd.ok).toBe(false);
    expect(afterAdd.files.at(-1)).toEqual({ file: "99-open-everything.yaml", status: "unknown" });

    await expect(verifyFiles(db.store, request.id, [])).rejects.toThrow("files must be a list");
    await expect(verifyFiles(db.store, request.id, [{ path: "a", sha256: "not-a-checksum" }])).rejects.toThrow("files must be a list");
    await expect(verifyFiles(db.store, request.id, [sent[0], sent[0]])).rejects.toThrow("sent twice");
  });
});
