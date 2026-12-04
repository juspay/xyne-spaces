import { isSameTemplateFamily } from "../tools/sandbox/template-rotation.js";
import { gitScopeReposForProfile, type GitScopeProfileRepos } from "./repos.js";

/** The part of a sandbox profile the template rule reads. */
export interface TemplateRuleProfile extends GitScopeProfileRepos {
  readonly template: string;
}

/**
 * True when `template` is `base` or a copy of it. Copies are the rotation
 * variants the code knows (isSameTemplateFamily) and also any name that is the
 * base plus "-" and one letter: deployments name copies that way, and the
 * rotation list is kept by hand, so a copy missing from it must not look like
 * an empty template.
 */
function isTemplateOrCopy(template: string, base: string): boolean {
  if (isSameTemplateFamily(template, base)) return true;
  return template.length === base.length + 2 && template.startsWith(`${base}-`) && /^[a-z]$/.test(template.slice(-1));
}

/**
 * The repositories whose code a template's disk holds: every repository listed
 * by a built-in profile that names that template (or one of its rotation
 * copies). A template no built-in names has nothing baked in.
 *
 * `builtIns` are the profiles that ship in code. They are the record of what
 * each template's builder job puts on its disk.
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
 * The template rule: a profile may use a template only if every repository
 * baked into that template's disk is on the profile's own list. The gateway
 * limits what a sandbox can fetch and push, but code already on the disk never
 * passes through it; this is what stops a profile from picking a template to
 * read another profile's code.
 *
 * Returns the baked repositories the profile does not list (empty = allowed).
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

/** The refusal text for a profile that breaks the template rule; names the template and the repositories. */
export function templateRuleMessage(profileKey: string, template: string, missing: readonly string[]): string {
  return (
    `sandbox profile "${profileKey}": template "${template}" holds code of ${missing.length === 1 ? "a repository" : "repositories"} ` +
    `not on this profile's list (${missing.join(", ")}). A profile may only use a template whose baked repositories are all on its list.`
  );
}
