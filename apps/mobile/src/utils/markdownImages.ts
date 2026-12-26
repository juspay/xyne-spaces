/** A custom emoji cached on this phone (htmlToMD): the one image Markdown text may draw. */
const IMAGE_START = /!(?=\[)(?!\[:[^\[\]`<\\\n]*\]\(file:\/\/[\w./%~+=@:-]+\))/g;

/**
 * Markdown with its images as links: a drawn image is fetched from its address without a tap, so the
 * reader opens it instead (the dashboard's AnswerImage does the same). Code reads the same as before.
 */
export const imagesAsLinks = (markdown: string): string => markdown.replace(IMAGE_START, '!\u200b');
