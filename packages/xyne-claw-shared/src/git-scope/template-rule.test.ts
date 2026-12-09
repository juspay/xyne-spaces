import { describe, expect, it } from "vitest";
import { GitScopeError, NO_CODE_TEMPLATES, bakedReposMissingFromProfile, isNoCodeTemplate, templateBakedRepos, templateRuleMessage, templateRuleProblem, type TemplateRuleProfile } from "./index.js";

const aux = (name: string, url: string) => ({ name, url });
const BUILT_INS: Record<string, TemplateRuleProfile> = {
  lotus: {
    template: "lotus-workspace-template",
    repoUrl: "ssh://git@ssh.bitbucket.example.net/lp/torana.git",
    auxRepos: [aux("pluto", "ssh://git@ssh.bitbucket.example.net/lp/pluto.git")],
  },
  // two built-ins on one template: its disk holds both
  ardra: { template: "ardra-workspace-template", repoUrl: "ssh://git@ssh.bitbucket.example.net/jbiz/ardra.git" },
  "ardra-dashboard": { template: "ardra-workspace-template", repoUrl: "ssh://git@ssh.bitbucket.example.net/jbiz/ardra-dashboard.git" },
  // a built-in with no repository bakes nothing
  browser: { template: "agent-workspace-browser-template" },
};

describe("templateBakedRepos", () => {
  it("is every repo of the built-in profiles that name the template, sorted", () => {
    expect(templateBakedRepos(BUILT_INS, "lotus-workspace-template")).toEqual(["bitbucket.example.net/lp/pluto", "bitbucket.example.net/lp/torana"]);
    expect(templateBakedRepos(BUILT_INS, "ardra-workspace-template")).toEqual(["bitbucket.example.net/jbiz/ardra", "bitbucket.example.net/jbiz/ardra-dashboard"]);
  });

  it("counts a copy of the template (base name plus one letter) as the same template, listed for rotation or not", () => {
    const base = templateBakedRepos(BUILT_INS, "lotus-workspace-template");
    expect(templateBakedRepos(BUILT_INS, "lotus-workspace-template-a")).toEqual(base);
    expect(templateBakedRepos(BUILT_INS, "lotus-workspace-template-f")).toEqual(base);
    // not a copy: two letters, a digit, an upper-case letter, no dash
    for (const other of ["lotus-workspace-template-ab", "lotus-workspace-template-1", "lotus-workspace-template-A", "lotus-workspace-templatea"]) {
      expect(templateBakedRepos(BUILT_INS, other), other).toEqual([]);
    }
  });

  it("is empty for a template no built-in names, and for one whose built-in has no repo", () => {
    expect(templateBakedRepos(BUILT_INS, "kata-workspace-template")).toEqual([]);
    expect(templateBakedRepos(BUILT_INS, "agent-workspace-browser-template")).toEqual([]);
    // a name that only starts like a known one is a different template
    expect(templateBakedRepos(BUILT_INS, "lotus-workspace-template-extra")).toEqual([]);
  });
});

describe("bakedReposMissingFromProfile", () => {
  const mine = "https://github.com/acme/app.git";

  it("allows any profile on a template with nothing baked in", () => {
    expect(bakedReposMissingFromProfile(BUILT_INS, { template: "kata-workspace-template", repoUrl: mine })).toEqual([]);
    expect(bakedReposMissingFromProfile(BUILT_INS, { template: "agent-workspace-browser-template" })).toEqual([]);
  });

  it("refuses a profile that picks a template holding repos it does not list, and names them", () => {
    expect(bakedReposMissingFromProfile(BUILT_INS, { template: "lotus-workspace-template", repoUrl: mine })).toEqual([
      "bitbucket.example.net/lp/pluto",
      "bitbucket.example.net/lp/torana",
    ]);
    // listing one of the two is not enough
    expect(
      bakedReposMissingFromProfile(BUILT_INS, { template: "lotus-workspace-template", repoUrl: "ssh://git@ssh.bitbucket.example.net/lp/torana.git" }),
    ).toEqual(["bitbucket.example.net/lp/pluto"]);
    // the same through a rotation copy of the template
    expect(bakedReposMissingFromProfile(BUILT_INS, { template: "lotus-workspace-template-b", repoUrl: mine })).toHaveLength(2);
  });

  it("allows a profile that lists every baked repo, in any address form, with repos of its own on top", () => {
    expect(
      bakedReposMissingFromProfile(BUILT_INS, {
        template: "lotus-workspace-template",
        repoUrl: mine,
        auxRepos: [aux("t", "https://bitbucket.example.net/scm/LP/torana.git"), aux("p", "git@ssh.bitbucket.example.net:lp/pluto.git")],
      }),
    ).toEqual([]);
  });

  it("holds the built-in profiles to the same rule: two built-ins sharing a template must both list all of it", () => {
    expect(bakedReposMissingFromProfile(BUILT_INS, BUILT_INS["lotus"]!)).toEqual([]);
    expect(bakedReposMissingFromProfile(BUILT_INS, BUILT_INS["ardra"]!)).toEqual(["bitbucket.example.net/jbiz/ardra-dashboard"]);
    expect(bakedReposMissingFromProfile(BUILT_INS, BUILT_INS["ardra-dashboard"]!)).toEqual(["bitbucket.example.net/jbiz/ardra"]);
  });

  it("fails loudly when a profile or a built-in cannot be listed", () => {
    expect(() => bakedReposMissingFromProfile(BUILT_INS, { template: "lotus-workspace-template", repoUrl: "not-a-repo" })).toThrow(GitScopeError);
    const broken = { ...BUILT_INS, bad: { template: "lotus-workspace-template", repoUrl: "not-a-repo-either" } };
    expect(() => bakedReposMissingFromProfile(broken, { template: "lotus-workspace-template", repoUrl: mine })).toThrow(GitScopeError);
  });
});

describe("templateRuleMessage", () => {
  it("names the profile, the template and the repositories", () => {
    const text = templateRuleMessage("mine", "lotus-workspace-template", ["bitbucket.example.net/lp/pluto"]);
    expect(text).toContain('"mine"');
    expect(text).toContain('"lotus-workspace-template"');
    expect(text).toContain("bitbucket.example.net/lp/pluto");
  });
});

describe("templateRuleProblem: the whole rule", () => {
  const mine = "https://github.com/acme/app.git";
  const torana = "ssh://git@ssh.bitbucket.example.net/lp/torana.git";
  const pluto = "ssh://git@ssh.bitbucket.example.net/lp/pluto.git";
  const check = (profile: TemplateRuleProfile, record: Record<string, TemplateRuleProfile> = BUILT_INS) => templateRuleProblem(record, profile, "mine");

  it("the templates known to hold no code are one short list: the plain one, the docker-dev one and the browser one", () => {
    expect(NO_CODE_TEMPLATES).toEqual(["kata-workspace-template", "kata-workspace-docker-dev-template", "agent-workspace-browser-template"]);
    for (const template of NO_CODE_TEMPLATES) expect(isNoCodeTemplate(template), template).toBe(true);
    expect(isNoCodeTemplate("lotus-workspace-template")).toBe(false);
    // the tarball template unpacks a workspace with code at boot: it is not one of them
    expect(isNoCodeTemplate("agent-workspace-tarball-template")).toBe(false);
  });

  it("a profile on a no-code template may list any repositories, or none", () => {
    for (const template of NO_CODE_TEMPLATES) {
      expect(check({ template, repoUrl: mine }), template).toBeNull();
      expect(check({ template }), template).toBeNull();
    }
  });

  it("refuses a template no profile on record names: nobody can say what its disk holds", () => {
    for (const template of ["birbal-workspace-template", "sbx-git-template", "lotus-workspace-template-extra", "agent-workspace-tarball-template"]) {
      const problem = check({ template, repoUrl: mine });
      expect(problem, template).toContain(`the contents of template "${template}" are not on record`);
      // the same for a profile that lists nothing
      expect(check({ template }), template).not.toBeNull();
    }
  });

  it("the plain template takes any repos, and so does a template whose only profiles list no repo", () => {
    expect(check({ template: "kata-workspace-template", repoUrl: mine, auxRepos: [aux("t", torana)] })).toBeNull();
    expect(check({ template: "kata-workspace-template" })).toBeNull();
    expect(check({ template: "agent-workspace-browser-template", repoUrl: mine })).toBeNull();
  });

  it("on a template that holds code: the same repos pass, one fewer is refused and named, one more passes", () => {
    expect(check({ template: "lotus-workspace-template", repoUrl: torana, auxRepos: [aux("p", pluto)] })).toBeNull();
    const fewer = check({ template: "lotus-workspace-template", repoUrl: torana });
    expect(fewer).toContain("bitbucket.example.net/lp/pluto");
    expect(fewer).not.toContain("bitbucket.example.net/lp/torana");
    expect(check({ template: "lotus-workspace-template", repoUrl: mine, auxRepos: [aux("t", torana), aux("p", pluto)] })).toBeNull();
  });

  it("two profiles on record that share a template each have to list everything the other lists", () => {
    expect(check(BUILT_INS["ardra"]!)).toContain("bitbucket.example.net/jbiz/ardra-dashboard");
    expect(check(BUILT_INS["ardra-dashboard"]!)).toContain("bitbucket.example.net/jbiz/ardra)");
    const both = { ...BUILT_INS["ardra"]!, auxRepos: [aux("d", "ssh://git@ssh.bitbucket.example.net/jbiz/ardra-dashboard.git")] };
    expect(check(both)).toBeNull();
  });

  it("a copy of a template is the same template: listed for rotation, or the base name plus one letter", () => {
    const record: Record<string, TemplateRuleProfile> = {
      spaces: { template: "agent-workspace-gvisor-template", repoUrl: "https://github.com/acme/spaces.git" },
      lotus: BUILT_INS["lotus"]!,
    };
    for (const template of ["agent-workspace-gvisor-template-a", "agent-workspace-gvisor-template-f", "lotus-workspace-template-b"]) {
      expect(check({ template, repoUrl: mine }, record), template).toContain("not on this profile's list");
    }
    expect(check({ template: "agent-workspace-gvisor-template-c", repoUrl: "https://github.com/acme/spaces.git" }, record)).toBeNull();
    // not a copy: a different template, and not on record
    expect(check({ template: "lotus-workspace-template-ab", repoUrl: mine }, record)).toContain("are not on record");
  });

  it("with an empty record only the plain template is left", () => {
    expect(check({ template: "kata-workspace-template", repoUrl: mine }, {})).toBeNull();
    expect(check({ template: "lotus-workspace-template", repoUrl: torana }, {})).toContain("are not on record");
  });
});
