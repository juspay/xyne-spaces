import { prisma } from "../db.js";

export interface PersistedFile {
  id: string;
  originalFilename: string;
}

export function postedFileIds(files: readonly PersistedFile[], postedNames: readonly string[]): string[] {
  const names = new Set(postedNames);
  return files.filter((file) => names.has(file.originalFilename)).map((file) => file.id);
}

export async function markFilesPostedToThread(
  files: readonly PersistedFile[],
  postedNames: readonly string[],
): Promise<number> {
  const ids = postedFileIds(files, postedNames);
  if (ids.length === 0) return 0;
  const { count } = await prisma.chatAttachment.updateMany({
    where: { id: { in: ids }, postedToThreadAt: null },
    data: { postedToThreadAt: new Date() },
  });
  return count;
}

export async function postFilesToThread(
  upload: () => Promise<unknown>,
  persistedFiles: Promise<readonly PersistedFile[]>,
  postedNames: readonly string[],
  onMarkError: (err: unknown) => void,
): Promise<void> {
  await upload();
  void persistedFiles.then((files) => markFilesPostedToThread(files, postedNames)).catch(onMarkError);
}
