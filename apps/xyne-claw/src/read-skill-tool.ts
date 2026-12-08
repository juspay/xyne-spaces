/**
 * read_skill: the model's only way to open a skill. It names a skill (and, optionally, one
 * file inside it); there are no other file tools, so nothing else on this pod is readable.
 * Only skills pi loaded whose directory is under one of `roots` (the bundled skills and this
 * session's materialized skills) are offered; one pi found anywhere else (~/.pi/agent/skills,
 * <cwd>/.pi/skills) is ignored.
 *
 * Without a `read` tool pi leaves its own skill block (with file paths) out of the system
 * prompt; the list lives in this tool's description instead.
 */

import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { Type } from "@sinclair/typebox";
import type { Skill, ToolDefinition } from "@earendil-works/pi-coding-agent";

export const READ_SKILL = "read_skill";

const MAX_FILE_BYTES = 256 * 1024;
const MAX_LISTED_FILES = 200;
const MAX_DESCRIPTION_CHARS = 300;

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: undefined });
const real = (p: string) => realpath(p).catch(() => null);
const within = (path: string, dir: string) => {
  const rel = relative(dir, path);
  return !rel.startsWith("..") && !isAbsolute(rel);
};

/** The skill's files, relative to its directory. */
async function filesOf(dir: string): Promise<string> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)))
    .sort()
    .slice(0, MAX_LISTED_FILES)
    .join("\n");
}

/** read_skill over `skills` (those the model may invoke) whose directory is under one of `roots`. */
export async function createReadSkillTool(skills: Skill[], roots: string[]): Promise<ToolDefinition> {
  const realRoots = (await Promise.all(roots.map(real))).filter((r) => r !== null);
  // Each offered skill with its real directory, resolved once.
  const offered = new Map<string, { skill: Skill; dir: string }>();
  for (const skill of skills) {
    const dir = await real(dirname(skill.filePath));
    if (dir && !skill.disableModelInvocation && realRoots.some((r) => within(dir, r))) offered.set(skill.name, { skill, dir });
  }
  const listing = [...offered.values()].map(({ skill }) => `- ${skill.name}: ${skill.description.slice(0, MAX_DESCRIPTION_CHARS)}`).join("\n");
  return {
    name: READ_SKILL,
    label: "Read skill",
    description:
      "Load a skill's instructions when the task matches its description: give its name to read SKILL.md, " +
      "or a file path inside the skill (as SKILL.md refers to it) to read that file.\n" +
      (listing ? `Skills:\n${listing}` : "No skills are available."),
    parameters: Type.Object({
      name: Type.String({ description: "The skill's name, exactly as listed." }),
      file: Type.Optional(Type.String({ description: "A file inside the skill, relative to it (e.g. scripts/run.py). Leave out for SKILL.md." })),
    }),
    async execute(_toolCallId, params) {
      const p = params as { name: string; file?: string };
      const found = offered.get(p.name);
      if (!found) return text(`No skill named "${p.name}". Skills: ${[...offered.keys()].join(", ") || "none"}.`);
      const { skill, dir } = found;
      // Symlinks resolved before the check: the file has to be inside this skill.
      const path = await real(p.file ? resolve(dir, p.file) : skill.filePath);
      const info = path && within(path, dir) ? await stat(path) : null;
      if (!path || !info?.isFile()) return text(`No file "${p.file}" in skill ${p.name}. Its files:\n${await filesOf(dir)}`);
      if (info.size > MAX_FILE_BYTES) return text(`"${p.file}" is ${info.size} bytes, over ${MAX_FILE_BYTES}; copy it into the sandbox from ${path} instead.`);
      const buf = await readFile(path);
      if (buf.includes(0)) return text(`"${p.file}" is a binary file; copy it into the sandbox from ${path} to use it.`);
      return text(buf.toString("utf8") + (p.file ? "" : `\n\n[Skill directory: ${dir}. Its files:\n${await filesOf(dir)}]`));
    },
  } as ToolDefinition;
}
