/**
 * Text other people wrote, as a line of a tool's own result shows it: it holds no citation token
 * (`[clf-…]`, or the `__TOOL_CALL_ID__` one is filled in from), and only the result's own lines
 * start where a line of the result starts. Pure.
 */

const CITATION_MARKS_RE = /__TOOL_CALL_ID__|\[clf-/gi;
const LINE_BREAK_RE = /\r\n?|[\v\f\u0085\u2028\u2029]/g;
/** Deeper than the result's own detail lines (two spaces). */
const CONTINUATION_INDENT = "    ";

/** A space takes a mark's place, so the text on its two sides can't form another. */
export const withoutCitationMarks = (text: string): string => text.replace(CITATION_MARKS_RE, " ").replace(LINE_BREAK_RE, "\n");

/** A body: every line after the first is indented. */
export const quotedText = (text: string): string => withoutCitationMarks(text).replace(/\n(?=[^\n])/g, `\n${CONTINUATION_INDENT}`);

/** A name, title or other one-line value. */
export const quotedLine = (text: string): string => withoutCitationMarks(text).replace(/\s+/g, (run) => (run.includes("\n") ? " " : run));
