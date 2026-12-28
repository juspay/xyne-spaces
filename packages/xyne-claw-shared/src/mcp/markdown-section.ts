// A copy of @xyne/shared/canvas/markdownSection: xyne-claw-shared doesn't depend on @xyne/shared. Keep the two the same.
interface MarkdownSection {
  start: number;
  end: number;
  level: number;
  heading: string;
}

export type SectionAction = 'replace_section' | 'insert_section' | 'remove_section';

/** Callers map `status` to their own HTTP error. */
const sectionError = (status: number, message: string): Error & { status: number } =>
  Object.assign(new Error(message), { status });

function normalizedHeading(value: string): string {
  return value.trim().replace(/^#{1,6}\s+/, '').trim().toLocaleLowerCase();
}

function sections(markdown: string): MarkdownSection[] {
  const lines = markdown.split('\n');
  const headings: Array<Omit<MarkdownSection, 'end'>> = [];
  let fenced = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const match = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (match) {
      headings.push({ start: index, level: match[1]!.length, heading: match[2]! });
    }
  }
  return headings.map((heading, index) => ({
    ...heading,
    end:
      headings.slice(index + 1).find(candidate => candidate.level <= heading.level)?.start ??
      lines.length,
  }));
}

/** Edits one heading's section of any SDLC artifact's markdown. */
export function mutateMarkdownSection(input: {
  markdown: string;
  action: SectionAction;
  heading: string;
  sectionMarkdown?: string | undefined;
}): string {
  const matches = sections(input.markdown).filter(
    section => normalizedHeading(section.heading) === normalizedHeading(input.heading),
  );
  if (matches.length !== 1) {
    throw sectionError(
      409,
      matches.length === 0
        ? `[SECTION_NOT_FOUND] Section not found: ${input.heading}`
        : `[SECTION_AMBIGUOUS] Section heading is not unique: ${input.heading}`,
    );
  }
  const target = matches[0]!;
  const lines = input.markdown.split('\n');
  const replacement = input.sectionMarkdown?.trim();
  if (input.action !== 'remove_section') {
    if (!replacement) throw sectionError(400, 'Section Markdown is required');
    const replacementHeading = sections(replacement)[0];
    if (!replacementHeading || replacementHeading.start !== 0) {
      throw sectionError(400, 'Section Markdown must start with a Markdown heading');
    }
  }
  const replacementLines = replacement?.split('\n') ?? [];
  const next =
    input.action === 'insert_section'
      ? [...lines.slice(0, target.end), '', ...replacementLines, ...lines.slice(target.end)]
      : [
          ...lines.slice(0, target.start),
          ...replacementLines,
          ...(replacementLines.length > 0 && lines[target.end]?.trim() ? [''] : []),
          ...lines.slice(target.end),
        ];
  return `${next.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}
