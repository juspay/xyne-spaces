import { isSameTemplateFamily } from "../tools/sandbox/template-rotation.js";
import { gitScopeReposForProfile, type GitScopeProfileRepos } from "./repos.js";

/** The part of a sandbox profile the template rule reads. */
export interface TemplateRuleProfile extends GitScopeProfileRepos {
  readonly template: string;
}

/**
 * The templates known to hold no code: the plain default template, the same with Docker
 * (docker-dev), and the browser one. No repository is on their disk, so a profile on one may
 * list any repositories (they are cloned at setup), and a sandbox that has no profile may use
 * only these. Every other template is either on record through a built-in profile or refused.
 * A template belongs here only if its disk starts empty: no snapshot, and no boot step that
 * fetches or unpacks a repository.
 */
export const NO_CODE_TEMPLATES: readonly string[] = [
  "kata-workspace-template",
  "kata-workspace-docker-dev-template",
  "agent-workspace-browser-template",
];

/**
 * True when `template` is `base` or a copy of it. Copies are the rotation
 * variants the code knows (isSameTemplateFamily) and also any name that is the
 * base plus "-" and one letter: deployments name copies that way, and the
 * rotation list is kept by hand, so a copy missing from it must not look like
 * another template.
 */
export function isTemplateOrCopy(template: string, base: string): boolean {
  if (isSameTemplateFamily(template, base)) return true;
  return template.length === base.length + 2 && template.startsWith(`${base}-`) && /^[a-z]$/.test(template.slice(-1));
}

/** True for a template known to hold no code (NO_CODE_TEMPLATES), or a copy of one. */
export function isNoCodeTemplate(template: string): boolean {
  return NO_CODE_TEMPLATES.some((base) => isTemplateOrCopy(template, base));
}

/** True when a built-in profile names `template` or a copy of it: then what its disk holds is on record. */
function isOnRecord(builtIns: Readonly<Record<string, TemplateRuleProfile>>, template: string): boolean {
  return Object.values(builtIns).some((builtIn) => isTemplateOrCopy(template, builtIn.template));
}

/**
 * The repositories whose code a template's disk holds: every repository listed
 * by a built-in profile that names that template (or one of its rotation
 * copies).
 *
 * `builtIns` are the profiles that ship in code. They are the one record of
 * what each template's builder job puts on its disk; there is no second list.
 */
export function templateBakedRepos(builtIns: Readonly<Record<string, TemplateRuleProfile>>, template: string): string[] {
  const baked = new Set<string>();
  for (const [key, builtIn] of Object.entries(builtIns)) {
    if (!isTemplateOrCopy(template, builtIn.template)) continue;
    for (const repo of gitScopeReposForProfile({ ...builtIn, slug: key })) baked.add(repo);
  }
  return [...baked].sort();
}

/**
 * The baked repositories the profile does not list (empty = none missing): a
 * profile may use a template only if every repository baked into that
 * template's disk is on the profile's own list. The gateway limits what a
 * sandbox can fetch and push, but code already on the disk never passes through
 * it; this is what stops a profile from picking a template to read another
 * profile's code. The disk may hold fewer repositories than the profile lists
 * (the rest are cloned at setup), never more.
 *
 * Throws GitScopeError when the profile or a built-in cannot be listed.
 */
export function bakedReposMissingFromProfile(
  builtIns: Readonly<Record<string, TemplateRuleProfile>>,
  profile: TemplateRuleProfile,
): string[] {
  const baked = templateBakedRepos(builtIns, profile.template);
  if (baked.length === 0) return [];
  const listed = new Set(gitScopeReposForProfile(profile));
  return baked.filter((repo) => !listed.has(repo));
}

/** The refusal text for a profile whose template holds repositories it does not list; names the template and the repositories. */
export function templateRuleMessage(profileKey: string, template: string, missing: readonly string[]): string {
  return (
    `sandbox profile "${profileKey}": template "${template}" holds code of ${missing.length === 1 ? "a repository" : "repositories"} ` +
    `not on this profile's list (${missing.join(", ")}). A profile may only use a template whose baked repositories are all on its list.`
  );
}

/**
 * The template rule, whole: what a sandbox's disk holds is on its profile's
 * list, and the list that is signed is the profile's. Returns the refusal
 * text, or null when the profile may use its template.
 *
 *  - A template known to hold no code (NO_CODE_TEMPLATES): any profile.
 *  - A template no built-in profile names: refused. What its disk holds is not
 *    on record, so nobody can say it holds nothing the profile does not list.
 *  - Any other template: every repository on its disk must be on the profile's
 *    list (bakedReposMissingFromProfile).
 *
 * The save check calls this. The vault checks each list it signs against its template's disk too
 * (claw-encryption built_in_profiles.rs `disk_problem`).
 * Throws GitScopeError when the profile or a built-in cannot be listed.
 */
export function templateRuleProblem(
  builtIns: Readonly<Record<string, TemplateRuleProfile>>,
  profile: TemplateRuleProfile,
  profileKey: string,
): string | null {
  const template = profile.template;
  if (isNoCodeTemplate(template)) return null;
  if (!isOnRecord(builtIns, template)) {
    return (
      `sandbox profile "${profileKey}": the contents of template "${template}" are not on record. No built-in profile names it, and it is not a template known to hold no code ` +
      `(${NO_CODE_TEMPLATES.join(", ")}), so nobody can say its disk holds only this profile's repositories. Use the plain template, or a template whose built-in profile's repositories are all on this profile's list.`
    );
  }
  const missing = bakedReposMissingFromProfile(builtIns, profile);
  return missing.length > 0 ? templateRuleMessage(profileKey, template, missing) : null;
}
