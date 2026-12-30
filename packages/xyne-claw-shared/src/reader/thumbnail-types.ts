export const PDF_TYPE = "application/pdf";

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp"]);

const bare = (mimeType: string): string => mimeType.split(";")[0]!.trim().toLowerCase();

export const isPdfType = (mimeType: string): boolean => bare(mimeType) === PDF_TYPE;

export const isImageType = (mimeType: string): boolean => IMAGE_TYPES.has(bare(mimeType));

export const canRenderThumbnail = (mimeType: string): boolean => isPdfType(mimeType) || isImageType(mimeType);
