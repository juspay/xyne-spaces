import type { ZipManifestEntry } from "./zip.js";

/** The archive's table of contents for the agent; `stopped` says why its reading ended early. */
export function buildManifestMd(archiveFileName: string, manifest: ZipManifestEntry[], stopped?: string): string {
  const lines: string[] = [
    `# Archive: ${archiveFileName}`,
    "",
    `Entries: ${manifest.length}`,
    "",
    ...(stopped ? [`_(Not read to the end: ${stopped}. What comes after the last entry below is missing.)_`, ""] : []),
    "| Status | Path | Size | Output / Reason |",
    "| --- | --- | --- | --- |",
  ];
  for (const m of manifest) {
    const sizeKb = m.bytes > 0 ? `${Math.max(1, Math.round(m.bytes / 1024))} KB` : "—";
    const tail = m.status === "extracted" ? (m.outputPath ?? "") : (m.reason ?? "");
    lines.push(`| ${m.status} | \`${m.path}\` | ${sizeKb} | ${tail} |`);
  }
  return lines.join("\n") + "\n";
}
