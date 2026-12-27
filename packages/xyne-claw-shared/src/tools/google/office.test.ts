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
