/**
 * A plain tar file (ustar) of text files, so a set of generated files comes
 * down as one download. Only what that needs: regular files, short paths,
 * one fixed time for every entry so the same files give the same bytes.
 */

const BLOCK = 512;

function field(header: Buffer, offset: number, length: number, text: string): void {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length > length) throw new Error("a tar header field is too long");
  bytes.copy(header, offset);
}

function octal(value: number, length: number): string {
  return `${value.toString(8).padStart(length - 1, "0")}\0`;
}

export function tarArchive(files: ReadonlyArray<{ path: string; content: string }>, modifiedAt: Date): Buffer {
  const mtime = Math.max(0, Math.floor(modifiedAt.getTime() / 1000));
  const blocks: Buffer[] = [];
  for (const file of files) {
    if (!/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(file.path) || file.path.split("/").some((part) => part === "." || part === "..")) {
      throw new Error("a file path cannot be written to the archive");
    }
    const slash = file.path.lastIndexOf("/");
    const body = Buffer.from(file.content, "utf8");
    const header = Buffer.alloc(BLOCK);
    field(header, 0, 100, slash < 0 ? file.path : file.path.slice(slash + 1));
    field(header, 100, 8, octal(0o644, 8));
    field(header, 108, 8, octal(0, 8));
    field(header, 116, 8, octal(0, 8));
    field(header, 124, 12, octal(body.length, 12));
    field(header, 136, 12, octal(mtime, 12));
    header.fill(" ", 148, 156); // the checksum is taken with its own field as spaces
    header[156] = "0".charCodeAt(0); // a regular file
    field(header, 257, 6, "ustar\0");
    field(header, 263, 2, "00");
    if (slash >= 0) field(header, 345, 155, file.path.slice(0, slash));
    let sum = 0;
    for (const byte of header) sum += byte;
    field(header, 148, 8, `${sum.toString(8).padStart(6, "0")}\0 `);
    blocks.push(header, body, Buffer.alloc((BLOCK - (body.length % BLOCK)) % BLOCK));
  }
  blocks.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(blocks);
}
