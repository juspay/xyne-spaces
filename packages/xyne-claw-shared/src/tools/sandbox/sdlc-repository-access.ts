import type { Session } from "@xyne/kata-sdk";
import type { ToolExecutionContext } from "../types.js";

/**
 * SDLC repository access for a sandbox, without any login.
 *
 * A sandbox holds no git key, token or password. Its git goes through
 * git-gateway, which lets through only the repositories on the sandbox's own
 * signed list and adds its own credential on the way out. So all this flow
 * gives a sandbox is what git needs besides a login: where the repository is
 * cloned from, its base branch, and the name and email commits should carry.
 *
 * It also removes what an older version of this flow left in a sandbox: that
 * version wrote the repository's login into a git credential helper file.
 */

/** Who asks, for which Repository. Both ids come from backend run context, never the LLM. */
export interface SdlcRepositoryAccessBinding {
  repoId: string;
  workspaceId: string;
  actorUserId: string;
}

/** How claw reaches claw-auth, which forwards to Spaces under the run's session token. */
export interface SdlcRepositoryAccessTransport {
  authUrl: string;
  /** Signs the call as the runtime (never a key). */
  serviceAuth?: ToolExecutionContext["serviceAuth"];
  runSessionId: string;
  sessionToken: string;
}

export interface SdlcRepositoryAccessTarget {
  name: string;
  cloneUrl: string;
  baseBranch: string;
}

/** The name and email commits to a repository carry. Not a login. */
export interface SdlcCommitIdentity {
  name: string;
  email: string;
}

export interface SdlcRepositoryAccess {
  repository: SdlcRepositoryAccessTarget;
  /** Null when Spaces holds no account for the repository; commits then keep whatever identity git already has. */
  identity: SdlcCommitIdentity | null;
}

// Every file this flow writes starts with `<root>/.sdlc-`, so cleanup can sweep them.
const ROOT = "/tmp";
const IDENTITY_SCRIPT = `${ROOT}/.sdlc-install.cjs`;
const CLEANUP_SCRIPT = `${ROOT}/.sdlc-cleanup.cjs`;

/**
 * Asks claw-auth (which asks Spaces) where the repository lives and which
 * commit identity goes with it. Spaces checks that the run's user is a member
 * of the repository. Only the repository's coordinates and the identity are
 * read from the answer: nothing else in it is kept or passed on.
 */
export async function requestSdlcRepositoryAccess(
  binding: SdlcRepositoryAccessBinding,
  transport: SdlcRepositoryAccessTransport,
): Promise<SdlcRepositoryAccess> {
  const { authUrl, serviceAuth, runSessionId, sessionToken } = transport;
  if (!authUrl || !serviceAuth || !runSessionId || !sessionToken) {
    throw new Error("Claw auth URL, service signer or session token is unavailable for repository access");
  }
  const url = `${authUrl.replace(/\/+$/, "")}/claw/api/v1/sessions/${encodeURIComponent(runSessionId)}/sdlc/repository-access`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...serviceAuth("POST", url), Authorization: `Bearer ${sessionToken}` },
    body: JSON.stringify({ repoId: binding.repoId, workspaceId: binding.workspaceId, actorUserId: binding.actorUserId }),
    signal: AbortSignal.timeout(20_000),
  });
  const payload = (await response.json().catch(() => ({}))) as {
    error?: unknown;
    repository?: Partial<Record<keyof SdlcRepositoryAccessTarget, unknown>> | null;
    identity?: Partial<Record<keyof SdlcCommitIdentity, unknown>> | null;
  };
  if (!response.ok) {
    const reason = typeof payload.error === "string" ? `: ${payload.error.slice(0, 300)}` : "";
    throw new Error(`Repository access rejected (HTTP ${response.status})${reason}`);
  }
  const { name, cloneUrl, baseBranch } = payload.repository ?? {};
  if (typeof name !== "string" || !name || typeof cloneUrl !== "string" || !cloneUrl || typeof baseBranch !== "string" || !baseBranch) {
    throw new Error("Repository access returned no repository coordinates");
  }
  const who = payload.identity;
  const identity =
    typeof who?.name === "string" && who.name && typeof who.email === "string" && who.email
      ? { name: who.name, email: who.email }
      : null;
  return { repository: { name, cloneUrl, baseBranch }, identity };
}

/**
 * The script that sets a repository's commit identity in a sandbox. It first
 * removes any git login an older version of this flow left there, so no such
 * login is still in place when git is used next.
 *
 * It carries the clone address, a name and an email. Nothing secret.
 * Global user.* covers git before 2.36, which lacks includeIf hasconfig.
 */
export function buildSdlcCommitIdentityScript(input: {
  cloneUrl: string;
  identity: SdlcCommitIdentity | null;
  root?: string;
}): string {
  const params = JSON.stringify({
    root: input.root ?? ROOT,
    cloneUrl: input.cloneUrl,
    name: input.identity?.name ?? null,
    email: input.identity?.email ?? null,
  });
  return `const fs=require("node:fs");
const c=require("node:crypto");
const {execFileSync}=require("node:child_process");
const input=${params};
try{
const read=(...args)=>{try{return execFileSync("git",["config","--global",...args],{encoding:"utf8",stdio:["ignore","pipe","ignore"]})}catch{return ""}};
const git=(...args)=>execFileSync("git",["config","--global",...args],{stdio:"ignore"});
const helper=v=>v.startsWith(input.root+"/.sdlc-git-credential-");
const helpers=read("--get-regexp","^(credential\\\\..+\\\\.helper|credential\\\\.helper)$").split("\\n").filter(Boolean).map(l=>{const i=l.indexOf(" ");return i<0?[l,""]:[l.slice(0,i),l.slice(i+1)]});
for(const k of new Set(helpers.filter(([k,v])=>k!=="credential.helper"&&helper(v)).map(([k])=>k))){try{git("--unset-all",k)}catch{}}
if(helpers.some(([k,v])=>k==="credential.helper"&&helper(v))){try{git("--unset-all","credential.helper","\\\\.sdlc-git-credential-")}catch{}}
for(const f of fs.readdirSync(input.root)){if(f.startsWith(".sdlc-git-credential-")||f===".sdlc-private-key"||f===".sdlc-envelope.json"||f===".sdlc-keygen.cjs")fs.rmSync(input.root+"/"+f,{recursive:true,force:true})}
if(input.name!==null||input.email!==null){
if(typeof input.cloneUrl!=="string"||!/^https:\\/\\/[a-z0-9][a-z0-9.-]*[a-z0-9]\\//.test(input.cloneUrl)||/[\\s'"\\\\]/.test(input.cloneUrl))throw new Error("repository");
const name=String(input.name||"").replace(/[\\r\\n<>"\\\\]/g,"").trim().slice(0,200);
const email=String(input.email||"").trim();
if(!name||!/^[^\\s<>@"\\\\]+@[^\\s<>@"\\\\]+$/.test(email))throw new Error("identity");
const id=c.randomBytes(16).toString("hex");
const identity=input.root+"/.sdlc-git-identity-"+id+".gitconfig";
fs.writeFileSync(identity,"[user]\\n\\tname = \\""+name+"\\"\\n\\temail = \\""+email+"\\"\\n",{mode:0o600});
// Global identity first: an includeIf only overrides user.* written above it in the file.
git("user.name",name);
git("user.email",email);
git("--add","includeIf.hasconfig:remote.*.url:"+input.cloneUrl+".path",identity);
fs.writeFileSync(input.root+"/.sdlc-git-identity-global.json",JSON.stringify({name,email}),{mode:0o600});
}
}catch{
process.stderr.write("SDLC commit identity setup failed\\n");
process.exitCode=1;
}finally{
try{fs.rmSync(__filename,{force:true})}catch{}
}
`;
}

export function buildSdlcGitCleanupScript(root = ROOT): string {
  return `const fs=require("node:fs");
const {execFileSync}=require("node:child_process");
const root=${JSON.stringify(root)};
const git=a=>{try{return execFileSync("git",["config","--global",...a],{encoding:"utf8",stdio:["ignore","pipe","ignore"]})}catch{return ""}};
const owned=v=>v.startsWith(root+"/.sdlc-git-credential-")||v.startsWith(root+"/.sdlc-git-identity-");
const entries=git(["--get-regexp","^(credential\\\\..+\\\\.helper|credential\\\\.helper|includeif\\\\..+\\\\.path|core\\\\.hookspath)$"]).split("\\n").filter(Boolean).map(l=>{const i=l.indexOf(" ");return i<0?[l,""]:[l.slice(0,i),l.slice(i+1)]});
for(const k of new Set(entries.filter(([k,v])=>k!=="credential.helper"&&k!=="core.hookspath"&&owned(v)).map(([k])=>k)))git(["--unset-all",k]);
if(entries.some(([k,v])=>k==="credential.helper"&&owned(v)))git(["--unset-all","credential.helper","\\.sdlc-git-credential-"]);
if(entries.some(([k,v])=>k==="core.hookspath"&&v==="/tmp/.sdlc-git-hooks"))git(["--unset-all","core.hooksPath"]);
try{const m=JSON.parse(fs.readFileSync(root+"/.sdlc-git-identity-global.json","utf8"));if(git(["--get","user.name"]).trim()===m.name)git(["--unset-all","user.name"]);if(git(["--get","user.email"]).trim()===m.email)git(["--unset-all","user.email"]);}catch{}
for(const f of fs.readdirSync(root)){if(f.startsWith(".sdlc-"))fs.rmSync(root+"/"+f,{recursive:true,force:true})}
`;
}

/**
 * Sets the repository's commit identity in the sandbox (and removes an older
 * version's login from it). Sends one script and runs it; the script holds a
 * clone address, a name and an email.
 */
export async function setSdlcCommitIdentity(session: Session, access: SdlcRepositoryAccess): Promise<void> {
  const script = buildSdlcCommitIdentityScript({ cloneUrl: access.repository.cloneUrl, identity: access.identity });
  await session.files.write(IDENTITY_SCRIPT, Buffer.from(script, "utf8"));
  const installed = await session.commands.run(`node ${IDENTITY_SCRIPT}`, 15_000);
  if (installed.exitCode !== 0) throw new Error("Sandbox commit identity setup failed");
}

/** Removes the commit identities this flow set, and every login an older version of it wrote. */
export async function cleanupSdlcGitCredentialMaterial(session: Session): Promise<void> {
  await session.files.write(CLEANUP_SCRIPT, Buffer.from(buildSdlcGitCleanupScript(), "utf8"));
  await session.commands.run(`node ${CLEANUP_SCRIPT}; rm -rf /tmp/.sdlc-*`, 10_000);
}
