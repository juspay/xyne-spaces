/** What a chat message's files may hold, for claw-auth and its pages. No imports: the pages load this file by its path. */
const MB = 1024 * 1024;

export const UPLOAD_FILES_MAX = 10;
export const UPLOAD_FILE_MAX_BYTES = 25 * MB;
/** Images and videos travel to the agent in one request. */
export const UPLOAD_MEDIA_MAX_BYTES = 35 * MB;
export const UPLOAD_MEDIA_TOO_LARGE = `The files are too large together. Images and videos can be up to ${UPLOAD_MEDIA_MAX_BYTES / MB} MB in one message`;

// The images a model takes as an image block; any other image (SVG) is converted to text.
const MODEL_IMAGES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

export function isImageOrVideo(mimeType: string | undefined): boolean {
  const mime = (mimeType ?? "").split(";")[0]!.trim().toLowerCase();
  return MODEL_IMAGES.has(mime) || mime.startsWith("video/");
}
