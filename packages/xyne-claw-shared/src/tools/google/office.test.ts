import JSZip from "jszip";
import { expect, it } from "vitest";
import { xlsxToText } from "./office.js";

it.each([
  ["Id first", 'Id="rId1" Type="t" Target="worksheets/data.xml"'],
  ["Target first", 'Target="/xl/worksheets/data.xml" Type="t" Id="rId1"'],
])("reads a workbook whose sheet links have %s", async (_order, attributes) => {
  const zip = new JSZip();
  zip.file("xl/workbook.xml", '<workbook><sheets><sheet name="Plan" sheetId="1" r:id="rId1"/></sheets></workbook>');
  zip.file("xl/_rels/workbook.xml.rels", `<Relationships><Relationship ${attributes}/></Relationships>`);
  zip.file("xl/worksheets/data.xml", '<worksheet><sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData></worksheet>');
  expect(xlsxToText(await zip.generateAsync({ type: "nodebuffer" }))).toBe("--- Sheet: Plan ---\n7");
});

it.each([
  ["a time with seconds", 43_201 / 86_400, "12:00:01"],
  ["a time without seconds", 0.5, "12:00"],
  ["midnight", 0, "00:00"],
  ["a date", 45_292, "2024-01-01"],
  ["a date and time", 45_292.5, "2024-01-01 12:00"],
  ["a date and time with seconds", 45_292 + 43_259 / 86_400, "2024-01-01 12:00:59"],
])("shows %s as the sheet does", async (_what, serial, text) => {
  const zip = new JSZip();
  zip.file("xl/workbook.xml", '<workbook><sheets><sheet name="Plan" sheetId="1" r:id="rId1"/></sheets></workbook>');
  zip.file("xl/_rels/workbook.xml.rels", '<Relationships><Relationship Id="rId1" Type="t" Target="worksheets/data.xml"/></Relationships>');
  zip.file("xl/styles.xml", '<styleSheet><cellXfs count="1"><xf numFmtId="22"/></cellXfs></styleSheet>');
  zip.file("xl/worksheets/data.xml", `<worksheet><sheetData><row r="1"><c r="A1" s="0"><v>${serial}</v></c></row></sheetData></worksheet>`);
  expect(xlsxToText(await zip.generateAsync({ type: "nodebuffer" }))).toBe(`--- Sheet: Plan ---\n${text}`);
});

it.each([
  ["built in", '<cellXfs><xf numFmtId="46"/></cellXfs>', 1.5, "36:00"],
  ["custom", '<numFmts><numFmt numFmtId="164" formatCode="[h]:mm"/></numFmts><cellXfs><xf numFmtId="164"/></cellXfs>', 2 + 61 / 86_400, "48:01:01"],
  ["below a day", '<cellXfs><xf numFmtId="46"/></cellXfs>', 0.25, "6:00"],
  ["a colour, not a length", '<numFmts><numFmt numFmtId="164" formatCode="[Red]yyyy-mm-dd"/></numFmts><cellXfs><xf numFmtId="164"/></cellXfs>', 45_292, "2024-01-01"],
])("shows a length of time in hours (%s)", async (_what, styles, serial, text) => {
  const zip = new JSZip();
  zip.file("xl/workbook.xml", '<workbook><sheets><sheet name="Plan" sheetId="1" r:id="rId1"/></sheets></workbook>');
  zip.file("xl/_rels/workbook.xml.rels", '<Relationships><Relationship Id="rId1" Type="t" Target="worksheets/data.xml"/></Relationships>');
  zip.file("xl/styles.xml", `<styleSheet>${styles}</styleSheet>`);
  zip.file("xl/worksheets/data.xml", `<worksheet><sheetData><row r="1"><c r="A1" s="0"><v>${serial}</v></c></row></sheetData></worksheet>`);
  expect(xlsxToText(await zip.generateAsync({ type: "nodebuffer" }))).toBe(`--- Sheet: Plan ---\n${text}`);
});

it.each([
  ["yyyy-mm-dd;[h]:mm", 45_292, "2024-01-01"],
  ["yyyy-mm-dd;[h]:mm", -1.5, "-36:00"],
  ["yyyy-mm-dd;[h]:mm;0", 0, "0"],
  ["0.00;[h]:mm", 1.5, "1.5"],
  ["[h]:mm;@", -0.5, "-12:00"],
  ["[&lt;1]h:mm;[h]:mm", 0.5, "12:00"],
  ["[&lt;1]h:mm;[h]:mm", 1.5, "36:00"],
  ["0&quot;;&quot;;[h]:mm", 1.5, "1.5"],
])("reads a number by the section of its format that applies (%s, %s)", async (code, serial, text) => {
  const zip = new JSZip();
  zip.file("xl/workbook.xml", '<workbook><sheets><sheet name="Plan" sheetId="1" r:id="rId1"/></sheets></workbook>');
  zip.file("xl/_rels/workbook.xml.rels", '<Relationships><Relationship Id="rId1" Type="t" Target="worksheets/data.xml"/></Relationships>');
  zip.file("xl/styles.xml", `<styleSheet><numFmts><numFmt numFmtId="164" formatCode="${code}"/></numFmts><cellXfs><xf numFmtId="164"/></cellXfs></styleSheet>`);
  zip.file("xl/worksheets/data.xml", `<worksheet><sheetData><row r="1"><c r="A1" s="0"><v>${serial}</v></c></row></sheetData></worksheet>`);
  expect(xlsxToText(await zip.generateAsync({ type: "nodebuffer" }))).toBe(`--- Sheet: Plan ---\n${text}`);
});

const sheet = (value: number) => `<worksheet><sheetData><row r='1'><c r='B1'><v>${value}</v></c></row></sheetData></worksheet>`;
const twoSheets = (second: string) => {
  const zip = new JSZip();
  zip.file("xl/workbook.xml", `<workbook><sheets><sheet name="One" sheetId="1" r:id="rId1"/><sheet name='Q&amp;A' sheetId='2' r:id='rId2'/></sheets></workbook>`);
  zip.file("xl/_rels/workbook.xml.rels", `<Relationships><Relationship Id="rId1" Type="t" Target="worksheets/sheet1.xml"/><Relationship Id='rId2' Type='t' Target='${second}'/></Relationships>`);
  zip.file("xl/worksheets/sheet1.xml", sheet(1));
  zip.file("xl/worksheets/sheet2.xml", sheet(2));
  return zip.generateAsync({ type: "nodebuffer" });
};

it("reads attributes in single quotes", async () => {
  expect(xlsxToText(await twoSheets("worksheets/sheet2.xml"))).toBe("--- Sheet: One ---\n,1\n\n--- Sheet: Q&A ---\n,2");
});

it("names a sheet the file doesn't hold", async () => {
  expect(xlsxToText(await twoSheets("worksheets/none.xml"))).toBe("--- Sheet: One ---\n,1\n\n--- Sheet: Q&A ---\n(This sheet could not be found in the file, so its content is missing here.)");
});
