import { beforeEach, describe, expect, it } from "vitest";
import { parseSandboxEnvironmentPlatform } from "./platform.js";
import {
  approveRequest,
  approvedFiles,
  listRequests,
  nextProxyPort,
  rejectRequest,
  requestDetail,
  submitRequest,
  type RequestRow,
  type RequestStore,
} from "./requests.js";
import { TEST_PLATFORM_FILE, testSettings } from "./test-fixtures.js";

const PLATFORM = parseSandboxEnvironmentPlatform(TEST_PLATFORM_FILE);
const NO_CLUSTER = parseSandboxEnvironmentPlatform({ lists: TEST_PLATFORM_FILE.lists, cluster: null });

interface LiveRow {
  key: string;
  config: unknown;
  workspaceId: string;
  approvedRequestId: string;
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
        workspaceId: input.workspaceId,
        approvedRequestId: input.id,
        filesFingerprint: input.filesFingerprint,
        createdByUserId: input.requestedByUserId,
        updatedByUserId: input.reviewerId,
      });
      return true;
    },
    people: async (ids) => ids.filter((id) => id !== "ghost").map((id) => ({ id, name: `Name of ${id}`, email: `${id}@example.com` })),
    profileKeys: async () => live.map((row) => row.key),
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
