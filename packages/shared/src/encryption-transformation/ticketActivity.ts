/** A ticket's stage-move activity message, as the ticket mutators write it: `<name> moved ticket from "<from>" to "<to>"`. */
const STAGE_MOVE_REGEX = /moved ticket from "([^"]+)" to "([^"]+)"/;

/** The stage a stage-move activity message moved the ticket to; null when the text is not one. */
export function extractStageMoveTarget(text: string): string | null {
  return text.match(STAGE_MOVE_REGEX)?.[2] || null;
}
