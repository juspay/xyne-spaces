import JSZip from "jszip";

/** A zip of the given files; `STORE` is much quicker for large ones. */
export async function zipOf(files: Record<string, string | Buffer>, compression: "DEFLATE" | "STORE" = "DEFLATE"): Promise<Buffer> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(files)) zip.file(name, content);
  return zip.generateAsync({ type: "nodebuffer", compression });
}

/** Overwrites the unpacked size every header states. */
export function stateSize(zip: Buffer, size: number): Buffer {
  const out = Buffer.from(zip);
  for (let at = out.indexOf("PK\x01\x02", 0, "latin1"); at >= 0; at = out.indexOf("PK\x01\x02", at + 4, "latin1")) {
    out.writeUInt32LE(size, at + 24);
    out.writeUInt32LE(size, out.readUInt32LE(at + 42) + 22);
  }
  return out;
}

/** The archive with a Zip64 directory record as well, and its real numbers still in the ordinary one. */
export function withZip64Record(zip: Buffer): Buffer {
  const end = zip.lastIndexOf("PK\x05\x06", undefined, "latin1");
  const record = Buffer.alloc(56);
  record.write("PK\x06\x06", "latin1");
  record.writeBigUInt64LE(44n, 4);
  for (const at of [24, 32]) record.writeBigUInt64LE(BigInt(zip.readUInt16LE(end + 10)), at);
  record.writeBigUInt64LE(BigInt(zip.readUInt32LE(end + 12)), 40);
  record.writeBigUInt64LE(BigInt(zip.readUInt32LE(end + 16)), 48);
  const locator = Buffer.alloc(20);
  locator.write("PK\x06\x07", "latin1");
  locator.writeBigUInt64LE(BigInt(end), 8);
  return Buffer.concat([zip.subarray(0, end), record, locator, zip.subarray(end)]);
}

const XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`;
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

export const docxOf = (body: string): Promise<Buffer> =>
  zipOf({
    "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    "_rels/.rels": `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/document.xml": `${XML}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  });

export const LETTER = [
  `<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t>Plan &amp; budget</w:t></w:r></w:p>`,
  `<w:p><w:r><w:t xml:space="preserve">First </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>half</w:t><w:tab/><w:t>second</w:t><w:br/><w:t>next line   </w:t></w:r></w:p>`,
  `<w:p/><w:p></w:p><w:p></w:p><w:p></w:p>`,
  `<w:tbl><w:tblPr/><w:tr><w:tc><w:p><w:r><w:t>Name</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Cost</w:t></w:r></w:p></w:tc></w:tr>`,
  `<w:tr><w:tc><w:p><w:r><w:t>Desk</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>&#8364;40 &lt;net&gt;</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
  `<w:p><w:r><w:t>End</w:t></w:r></w:p><w:sectPr/>`,
].join("\n  ");

export const run = (text: string): string => `<a:r><a:rPr lang="en-US"/><a:t>${text}</a:t></a:r>`;
const slide = (content: string): string =>
  `${XML}<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld>${content}</p:cSld></p:sld>`;

/** A deck from the content of each slide, with notes by slide number. */
export const pptxOf = (slides: string[], notes: Record<number, string> = {}): Promise<Buffer> =>
  zipOf(
    Object.fromEntries([
      ...slides.map((s, i) => [`ppt/slides/slide${i + 1}.xml`, slide(s)]),
      ...Object.entries(notes).map(([n, s]) => [`ppt/notesSlides/notesSlide${n}.xml`, slide(s)]),
    ]),
  );

export const TABLE = `<a:tbl><a:tblGrid><a:gridCol w="1"/></a:tblGrid><a:tr h="1"><a:tc><a:txBody><a:p>${run("Cell one")}</a:p></a:txBody><a:tcPr/></a:tc><a:tc><a:txBody><a:p>${run("Cell two")}</a:p></a:txBody><a:tcPr/></a:tc></a:tr></a:tbl>`;

/** A workbook from the rows' XML of each sheet. */
export const xlsxOf = (sheets: Record<string, string>, sharedStrings = ""): Promise<Buffer> => {
  const names = Object.keys(sheets);
  return zipOf({
    "xl/workbook.xml": `${XML}<workbook xmlns:r="${REL}"><sheets>${names.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `${XML}<Relationships>${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`,
    "xl/styles.xml": `${XML}<styleSheet><numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd\\ hh:mm"/><numFmt numFmtId="165" formatCode="[Red]#,##0.00&quot; days&quot;"/></numFmts><cellStyleXfs count="1"><xf numFmtId="14"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/><xf numFmtId="164"><alignment horizontal="left"/></xf><xf numFmtId="165"/></cellXfs></styleSheet>`,
    "xl/sharedStrings.xml": `${XML}<sst>${sharedStrings}</sst>`,
    ...Object.fromEntries(names.map((n, i) => [`xl/worksheets/sheet${i + 1}.xml`, `${XML}<worksheet><cols><col min="1" max="1"/></cols><sheetData>${sheets[n]}</sheetData></worksheet>`])),
  });
};

/** Dates, shared and rich strings, inline text, gaps, and an empty sheet. */
export const ledger = (): Promise<Buffer> =>
  xlsxOf(
    {
      "Q1 &amp; Q2": [
        `<row r="1" spans="1:4"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="inlineStr"><is><t>Say "hi", ok</t></is></c></row>`,
        `<row r="4"><c r="A4" s="1"><v>46023</v></c><c r="B4" s="2"><v>46023.5</v></c><c r="C4" s="3"><v>1234.5</v></c><c r="D4" t="b"><v>1</v></c></row>`,
        `<row r="5"><c r="A5" s="1"/><c r="B5" s="1"/></row>`,
        `<row r="6"><c r="C6" t="str"><f>A1&amp;"x"</f><v>Date &lt;x&gt;</v></c><c r="D6" t="e"><v>#DIV/0!</v></c></row>`,
        `<row r="7"><c r="A7" s="1"/></row><row r="1048576"><c r="A1048576" s="1"/></row>`,
      ].join(""),
      Second: `<row><c t="s"><v>2</v></c><c><v>7</v></c></row>`,
      Empty: "",
    },
    `<si><t>Date</t></si><si><r><t xml:space="preserve">Rich </t></r><r><rPr><b/></rPr><t>text</t></r></si><si><t>line one\nline two</t></si>`,
  );
