/**
 * Every file transform, by name: what the encryption service's file route runs on a file it has
 * opened (`POST /internal/encryption/file/transform`, then the transformer's transform-file). A
 * transform gets the file's plaintext as a stream (it is never held whole by the caller) and its
 * `inputs`, and answers JSON (facts, a value) or bytes (a converted file). Filled per feature
 * (templates, office conversion, text extraction); nothing is registered until a feature needs it.
 * Workflow step transforms (HTTP step uploads, parsing; called from WorkflowStorageAdapter.transform in
 * apps/backend/src/workflowsV2/adapters/storage.ts) are registered here too: placeholder until the SDK hook exists.
 */

import { automationTemplatePaths, automationTemplateRender } from './files/automationTemplates.js';

export type FileTransformAnswer = { json: Record<string, unknown> } | { bytes: Uint8Array; contentType: string };

export type FileTransform = (file: AsyncIterable<Uint8Array>, inputs: Record<string, unknown>) => Promise<FileTransformAnswer>;

/** A transform the caller asked for wrongly (unknown name, bad inputs): the caller's fault, answered 400. */
export class FileTransformRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FileTransformRejected';
  }
}

export const FILE_TRANSFORMS: Record<string, FileTransform> = {
  automationTemplatePaths,
  automationTemplateRender,
  // Loaded on first use: it needs node builtins, which the browser bundle of this package must not pull in.
  uploadScreen: async (file, inputs) => (await import('./files/uploadScreen.js')).uploadScreen(file, inputs),
};

/** Runs the file transform `name`; an unknown name throws FileTransformRejected. */
export async function runFileTransform(
  name: string,
  file: AsyncIterable<Uint8Array>,
  inputs: Record<string, unknown>,
): Promise<FileTransformAnswer> {
  const transform = Object.hasOwn(FILE_TRANSFORMS, name) ? FILE_TRANSFORMS[name] : undefined;
  if (!transform) throw new FileTransformRejected(`unknown file transform "${name}"`);
  return transform(file, inputs);
}
