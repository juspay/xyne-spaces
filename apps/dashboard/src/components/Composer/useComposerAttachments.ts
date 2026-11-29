import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { toast } from 'sonner';
import { DANGEROUS_EXTENSIONS } from '@xyne/shared';

/** A file from the device, read to base64 the way the AI request sends it. */
export interface ComposerFileAttachment {
  id: string;
  name: string;
  size: number;
  type: string;
  file: File;
  data: string;
  mimeType: string;
  filename: string;
}

// File attachment limits — kept in sync with claw-auth's run-stream
// rehydration caps (xyne-claw-auth/backend/src/routes/run-stream.ts).
const MAX_INDIVIDUAL_FILE_SIZE = 10 * 1024 * 1024; // 10 MiB
const MAX_TOTAL_SIZE = 25 * 1024 * 1024; // 25 MiB
const MAX_ATTACHMENTS = 20;

const blockedExtensions = new Set(DANGEROUS_EXTENSIONS.map(ext => ext.toLowerCase()));

const isValidBase64 = (str: string): boolean => {
  if (!str || str.length === 0) return false;
  const base64Regex = /^[A-Za-z0-9+/]*={0,2}$/;
  if (!base64Regex.test(str)) return false;
  if (str.length % 4 !== 0) return false;
  return true;
};

function readAttachment(file: File): Promise<ComposerFileAttachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (): void => {
      const result = reader.result as string;
      const base64Match = result.match(/^data:([^;]+);base64,(.+)$/);
      if (!base64Match) {
        reject(new Error(`Invalid file format - not a valid data URL for file: ${file.name}`));
        return;
      }
      const [, , base64Data] = base64Match;
      if (!base64Data) {
        reject(new Error(`Empty file data for file: ${file.name}`));
        return;
      }
      if (!isValidBase64(base64Data)) {
        reject(new Error(`Invalid base64 data for file: ${file.name}`));
        return;
      }
      resolve({
        id: `${file.name}-${Date.now()}-${Math.random()}`,
        name: file.name,
        size: file.size,
        type: file.type,
        file,
        data: base64Data,
        mimeType: file.type,
        filename: file.name,
      });
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

/**
 * Files attached to an AI message: the AI composer's checks (blocked types, 10MB a
 * file, 25MB and 20 files in all) with a toast for each refusal, read to base64.
 */
export function useComposerAttachments(): {
  attachments: ComposerFileAttachment[];
  setAttachments: Dispatch<SetStateAction<ComposerFileAttachment[]>>;
  addFiles: (files: File[]) => Promise<void>;
  remove: (id: string) => void;
} {
  const [attachments, setAttachments] = useState<ComposerFileAttachment[]>([]);
  const latest = useRef(attachments);
  latest.current = attachments;

  const addFiles = useCallback(async (files: File[]): Promise<void> => {
    if (files.length === 0) return;
    const current = latest.current;

    const validFiles = files.filter(file => {
      const ext = file.name.split('.').pop()?.toLowerCase();
      return !ext || !blockedExtensions.has(`.${ext}`);
    });

    if (validFiles.length === 0) {
      toast.error('The selected file type is not allowed for security reasons.', {
        duration: 3000,
      });
      return;
    }

    const oversizedFiles = validFiles.filter(file => file.size > MAX_INDIVIDUAL_FILE_SIZE);
    if (oversizedFiles.length > 0) {
      const fileNames = oversizedFiles.map(f => f.name).join(', ');
      toast.error(`File(s) too large: ${fileNames}. Maximum file size is 10MB.`, {
        duration: 4000,
      });
      return;
    }

    const remaining = MAX_ATTACHMENTS - current.length;
    if (remaining <= 0) {
      toast.error(`Maximum ${MAX_ATTACHMENTS} attachments allowed.`, { duration: 3000 });
      return;
    }
    const allowedFiles = validFiles.slice(0, remaining);
    if (validFiles.length > remaining) {
      toast.error(`Maximum ${MAX_ATTACHMENTS} attachments allowed.`, { duration: 3000 });
    }

    const existingTotalSize = current.reduce((sum, att) => sum + att.size, 0);
    const newFilesSize = allowedFiles.reduce((sum, file) => sum + file.size, 0);
    if (existingTotalSize + newFilesSize > MAX_TOTAL_SIZE) {
      const totalMB = Math.round((existingTotalSize + newFilesSize) / (1024 * 1024));
      toast.error(
        `Total attachment size (${totalMB}MB) exceeds the 25MB limit. Please remove some attachments.`,
        { duration: 4000 },
      );
      return;
    }

    try {
      const newAttachments = await Promise.all(allowedFiles.map(readAttachment));
      setAttachments(prev => [...prev, ...newAttachments]);
      if (newAttachments.length > 1) {
        toast.success(`${newAttachments.length} files attached successfully`, { duration: 2000 });
      }
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'Error reading files. Please try again.';
      toast.error(errorMessage, { duration: 3000 });
    }
  }, []);

  const remove = useCallback((id: string): void => {
    setAttachments(prev => prev.filter(att => att.id !== id));
  }, []);

  return { attachments, setAttachments, addFiles, remove };
}
