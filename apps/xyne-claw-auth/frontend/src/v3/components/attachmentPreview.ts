const inlineTypes = new Set([
  "application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp",
  "video/mp4", "video/webm", "video/ogg", "video/quicktime",
]);

export function openAttachmentBlob(blob: Blob, filename: string): void {
  const mime = blob.type.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  const documentExtension = /\.(html?|xhtml?|svgz?|xml|xsl|xslt)$/i.exec(filename.trim());
  if (/^(?:text\/(?:plain|markdown|csv|json)|application\/json)$/.test(mime)) {
    blob = blob.slice(0, blob.size, "text/plain; charset=utf-8");
  } else if (/^(?:text\/html|image\/svg|.+[+/]xml)$/.test(mime) || documentExtension) {
    if (documentExtension && (!mime || mime === "application/octet-stream")) {
      const type = /^\.svg/i.test(documentExtension[0]) ? "image/svg+xml"
        : /^\.x?htm/i.test(documentExtension[0]) ? "text/html" : "application/xml";
      blob = blob.slice(0, blob.size, type);
    }
    openSandboxedPreview(blob, "Attachment");
    return;
  } else if (!inlineTypes.has(mime)) {
    downloadBlob(blob, filename);
    return;
  }

  const url = URL.createObjectURL(blob);
  window.open(url, "_blank", "noopener,noreferrer");
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function openSandboxedPreview(blob: Blob, kind: "Design" | "Attachment"): void {
  const sandbox = kind === "Design" ? "allow-scripts allow-forms allow-modals" : "";
  const artifactUrl = URL.createObjectURL(blob);
  const escapedArtifactUrl = artifactUrl
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  const wrapperHtml = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src blob:; style-src 'unsafe-inline'">
<style>html,body,iframe{width:100%;height:100%;margin:0;border:0}body{overflow:hidden;background:#fff}</style></head>
<body><iframe title="${kind} preview" sandbox="${sandbox}" referrerpolicy="no-referrer" src="${escapedArtifactUrl}"></iframe></body></html>`;
  const wrapperUrl = URL.createObjectURL(new Blob([wrapperHtml], { type: "text/html" }));
  window.open(wrapperUrl, "_blank", "noopener,noreferrer");
  window.setTimeout(() => {
    URL.revokeObjectURL(wrapperUrl);
    URL.revokeObjectURL(artifactUrl);
  }, 60_000);
}
