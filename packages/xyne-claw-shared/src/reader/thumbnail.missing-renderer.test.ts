import { describe, expect, it, vi } from "vitest";
import { pdf, png } from "./thumbnail.fixture.js";

vi.mock("@embedpdf/pdfium", () => {
  throw new Error("Cannot find module '@embedpdf/pdfium'");
});

describe("renderThumbnail without the pdf renderer", () => {
  it("rejects a pdf instead of crashing, and still draws images", async () => {
    const { renderThumbnail } = await import("./thumbnail.js");
    await expect(renderThumbnail(await pdf([200, 100]), "application/pdf")).rejects.toThrow();
    expect(await renderThumbnail(png(4, 4), "image/png")).not.toBeNull();
  });
});
