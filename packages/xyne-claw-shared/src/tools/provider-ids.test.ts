import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { idSegment } from "../mcp/url-path.js";
import * as googleCalendar from "./google/calendar.js";
import * as docs from "./google/docs.js";
import * as drive from "./google/drive.js";
import { addQuestionsToForm, getForm } from "./google/forms.js";
import { getAttachment, readEmail, starEmails, trashEmails, untrashEmails } from "./google/gmail.js";
import { appendValues, updateValues } from "./google/sheets.js";
import { addSlide } from "./google/slides.js";
import * as googleTasks from "./google/tasks.js";
import { createEvent, deleteEvent, searchEvents } from "./microsoft/calendar.js";
import { readFile, searchFiles } from "./microsoft/onedrive.js";
import { createDraft, readMessage, trashMessage } from "./microsoft/outlook.js";
import * as microsoftTasks from "./microsoft/tasks.js";
import * as teams from "./microsoft/teams.js";

const fetchMock = vi.fn(async (_url: string | URL, _init?: RequestInit) => Response.json({ data: "", value: [], start: {}, end: {} }));
beforeEach(() => {
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  for (const name of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) vi.stubEnv(name, "");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const GRAPH = "/v1.0/me";
const GMAIL = "/gmail/v1/users/me";
// Provider calls that take an id, and the path each must ask for.
const CALLS: Array<[name: string, call: (id: string) => Promise<unknown>, path: (segment: string) => string]> = [
  ["Outlook read", (id) => readMessage("t", id), (s) => `${GRAPH}/messages/${s}`],
  ["Outlook reply draft", (id) => createDraft("t", "a@example.com", "s", "b", undefined, id), (s) => `${GRAPH}/messages/${s}/createReply`],
  ["Outlook trash", (id) => trashMessage("t", id), (s) => `${GRAPH}/messages/${s}/move`],
  ["calendar search", (id) => searchEvents("t", undefined, id, undefined, undefined, 5), (s) => `${GRAPH}/calendars/${s}/calendarView`],
  ["calendar create", (id) => createEvent("t", id, "s", "2026-01-01T10:00:00", "2026-01-01T11:00:00"), (s) => `${GRAPH}/calendars/${s}/events`],
  ["calendar delete", (id) => deleteEvent("t", undefined, id), (s) => `${GRAPH}/events/${s}`],
  ["calendar delete, by calendar", (id) => deleteEvent("t", id, "e1"), (s) => `${GRAPH}/calendars/${s}/events/e1`],
  ["Gmail read", (id) => readEmail("t", id), (s) => `${GMAIL}/messages/${s}`],
  ["Gmail attachment", (id) => getAttachment("t", "m1", id, "a.txt", "text/plain"), (s) => `${GMAIL}/messages/m1/attachments/${s}`],
  ["Gmail attachment, by message", (id) => getAttachment("t", id, "a1", "a.txt", "text/plain"), (s) => `${GMAIL}/messages/${s}/attachments/a1`],
  ["Gmail trash", (id) => trashEmails("t", [id]), (s) => `${GMAIL}/messages/${s}/trash`],
  ["Gmail untrash", (id) => untrashEmails("t", [id]), (s) => `${GMAIL}/messages/${s}/untrash`],
  ["Gmail star", (id) => starEmails("t", [id], true), (s) => `${GMAIL}/messages/${s}/modify`],
  ["Google calendar delete", (id) => googleCalendar.deleteEvent("t", "c1", id), (s) => `/calendar/v3/calendars/c1/events/${s}`],
  ["Google task delete", (id) => googleTasks.deleteTask("t", "l1", id), (s) => `/tasks/v1/lists/l1/tasks/${s}`],
  ["Google task update", (id) => googleTasks.updateTaskStatus("t", "l1", id, true), (s) => `/tasks/v1/lists/l1/tasks/${s}`],
  ["Drive read", (id) => drive.readDriveFile("t", id), (s) => `/drive/v3/files/${s}`],
  ["Drive description", (id) => drive.updateDriveFileDescription("t", id, "d"), (s) => `/drive/v3/files/${s}`],
  ["Docs read", (id) => docs.readDocument("t", id), (s) => `/v1/documents/${s}`],
  ["Forms read", (id) => getForm("t", id), (s) => `/v1/forms/${s}`],
  ["Sheets update", (id) => updateValues("t", id, "A1", [["1"]]), (s) => `/v4/spreadsheets/${s}/values/A1`],
  ["Slides add", (id) => addSlide("t", id), (s) => `/v1/presentations/${s}:batchUpdate`],
  ["Microsoft task delete", (id) => microsoftTasks.deleteTask("t", "l1", id), (s) => `${GRAPH}/todo/lists/l1/tasks/${s}`],
  ["Microsoft task update", (id) => microsoftTasks.updateTaskStatus("t", "l1", id, true), (s) => `${GRAPH}/todo/lists/l1/tasks/${s}`],
  ["Teams channels", (id) => teams.listChannels("t", id), (s) => `/v1.0/teams/${s}/channels`],
  ["Teams chat", (id) => teams.readChatMessages("t", id, 5), (s) => `${GRAPH}/chats/${s}/messages`],
  ["Google calendar search", (id) => googleCalendar.searchEvents("t", undefined, id, undefined, undefined, 5), (s) => `/calendar/v3/calendars/${s}/events`],
  ["Google calendar create", (id) => googleCalendar.createEvent("t", id, "s", "2026-01-01T10:00:00Z", "2026-01-01T11:00:00Z"), (s) => `/calendar/v3/calendars/${s}/events`],
  ["Google calendar delete, by calendar", (id) => googleCalendar.deleteEvent("t", id, "e1"), (s) => `/calendar/v3/calendars/${s}/events/e1`],
  ["Google tasks", (id) => googleTasks.listTasks("t", id, false, 5), (s) => `/tasks/v1/lists/${s}/tasks`],
  ["Google task create", (id) => googleTasks.createTask("t", id, "a"), (s) => `/tasks/v1/lists/${s}/tasks`],
  ["Google task update, by list", (id) => googleTasks.updateTaskStatus("t", id, "k1", true), (s) => `/tasks/v1/lists/${s}/tasks/k1`],
  ["Google task delete, by list", (id) => googleTasks.deleteTask("t", id, "k1"), (s) => `/tasks/v1/lists/${s}/tasks/k1`],
  ["Drive share", (id) => drive.shareDriveFile("t", id, "reader", "user", "a@example.com"), (s) => `/drive/v3/files/${s}/permissions`],
  ["Drive file labels", (id) => drive.listDriveFileLabels("t", id), (s) => `/drive/v3/files/${s}/listLabels`],
  ["Drive label", (id) => drive.getDriveLabelDefinition("t", id), (s) => `/v2/labels/${s}`],
  ["Docs append", (id) => docs.appendToDocument("t", id, "a"), (s) => `/v1/documents/${s}`],
  ["Docs replace all", (id) => docs.replaceAllText("t", id, "a", "b"), (s) => `/v1/documents/${s}:batchUpdate`],
  ["Docs insert", (id) => docs.insertTextAt("t", id, 1, "a"), (s) => `/v1/documents/${s}:batchUpdate`],
  ["Docs delete range", (id) => docs.deleteRange("t", id, 1, 2), (s) => `/v1/documents/${s}:batchUpdate`],
  ["Docs replace range", (id) => docs.replaceRange("t", id, 1, 2, "a"), (s) => `/v1/documents/${s}:batchUpdate`],
  ["Docs text style", (id) => docs.updateTextStyle("t", id, 1, 2, { bold: true }), (s) => `/v1/documents/${s}:batchUpdate`],
  ["Docs paragraph style", (id) => docs.updateParagraphStyle("t", id, 1, 2, { namedStyleType: "HEADING_1" }), (s) => `/v1/documents/${s}:batchUpdate`],
  ["Drive label change", (id) => drive.modifyDriveFileLabels("t", id, [{ labelId: "l1", removeLabel: true }]), (s) => `/drive/v3/files/${s}/modifyLabels`],
  ["Forms add", (id) => addQuestionsToForm("t", id, [{ title: "q", type: "SHORT_ANSWER" }]), (s) => `/v1/forms/${s}`],
  ["Sheets append", (id) => appendValues("t", id, "A1", [["1"]]), (s) => `/v4/spreadsheets/${s}/values/A1:append`],
  ["Microsoft tasks", (id) => microsoftTasks.listTasks("t", id, false, 5), (s) => `${GRAPH}/todo/lists/${s}/tasks`],
  ["Microsoft task create", (id) => microsoftTasks.createTask("t", id, "a"), (s) => `${GRAPH}/todo/lists/${s}/tasks`],
  ["Microsoft task update, by list", (id) => microsoftTasks.updateTaskStatus("t", id, "k1", true), (s) => `${GRAPH}/todo/lists/${s}/tasks/k1`],
  ["Microsoft task delete, by list", (id) => microsoftTasks.deleteTask("t", id, "k1"), (s) => `${GRAPH}/todo/lists/${s}/tasks/k1`],
  ["Teams channel read, by team", (id) => teams.readChannelMessages("t", id, "c1", 5), (s) => `/v1.0/teams/${s}/channels/c1/messages`],
  ["Teams channel read", (id) => teams.readChannelMessages("t", "m1", id, 5), (s) => `/v1.0/teams/m1/channels/${s}/messages`],
  ["Teams channel send, by team", (id) => teams.sendChannelMessage("t", id, "c1", "a"), (s) => `/v1.0/teams/${s}/channels/c1/messages`],
  ["Teams channel send", (id) => teams.sendChannelMessage("t", "m1", id, "a"), (s) => `/v1.0/teams/m1/channels/${s}/messages`],
  ["Teams chat send", (id) => teams.sendChatMessage("t", id, "a"), (s) => `${GRAPH}/chats/${s}/messages`],
];

describe("an id from a tool call is one part of the address", () => {
  // The answer is a stub, so only the address asked for matters here.
  const asked = async (call: Promise<unknown>) => {
    await call.catch(() => undefined);
    return fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname);
  };

  it.each(CALLS)("%s", async (_name, call, path) => {
    for (const id of ["../a/b?x=", "AAMkAD+b/c=="]) {
      fetchMock.mockClear();
      expect((await asked(call(id)))[0]).toBe(path(encodeURIComponent(id)));
    }
    for (const id of ["..", ".", "  "]) {
      fetchMock.mockClear();
      await expect(call(id)).rejects.toThrow(/not a valid value|must not be empty|is required/);
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });

  it("checks every id of a list before the first call", async () => {
    await expect(trashEmails("t", ["m1", ".."])).rejects.toThrow("not a valid value");
    await expect(untrashEmails("t", ["m1", ".."])).rejects.toThrow("not a valid value");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks for an Outlook message's attachments by the same id", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ hasAttachments: true }));
    const message = `${GRAPH}/messages/${encodeURIComponent("AAMkAD+b/c==")}`;
    expect(await asked(readMessage("t", "AAMkAD+b/c=="))).toEqual([message, `${message}/attachments`]);
  });

  it.each(CALLS.filter(([name]) => /^(Outlook|calendar) /.test(name)))("puts back an id copied from a web link: %s", async (_name, call, path) => {
    expect((await asked(call("AAMkAD%2Bb%2fc%3D%3D")))[0]).toBe(path(encodeURIComponent("AAMkAD+b/c==")));
  });

  it("exports a Drive file by the same id", async () => {
    const id = "a+b/c", segment = encodeURIComponent(id);
    fetchMock.mockResolvedValueOnce(Response.json({ name: "d", mimeType: "application/vnd.google-apps.document" }));
    expect((await asked(drive.readDriveFile("t", id)))[1]).toMatch(new RegExp(`/files/${segment}/export$|/document/d/${segment}/export$`));
    fetchMock.mockClear();
    fetchMock.mockResolvedValueOnce(Response.json({ name: "s", mimeType: "application/vnd.google-apps.spreadsheet" }))
      .mockResolvedValueOnce(Response.json({ sheets: [{ properties: { sheetId: 0, title: "Data " } }] }));
    expect((await asked(drive.readDriveFile("t", id))).slice(1)).toEqual([`/v4/spreadsheets/${segment}`, `/v4/spreadsheets/${segment}/values/'Data%20'`]);
  });

  it("keeps the spaces of a sheet range and a file name", async () => {
    expect(await asked(updateValues("t", "s1", "Data ", [["1"]]))).toEqual(["/v4/spreadsheets/s1/values/Data%20"]);
    fetchMock.mockClear();
    expect((await asked(readFile("t", "/Docs/\u00a0a.txt")))[0]).toBe(`${GRAPH}/drive/root:/Docs/%C2%A0a.txt`);
    await expect(updateValues("t", "s1", "..", [["1"]])).rejects.toThrow("not a valid value");
  });

  it("asks OneDrive for a path part by part", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ name: "a.txt" }));
    expect(await asked(readFile("t", "/Docs/C# notes?.txt"))).toEqual([
      `${GRAPH}/drive/root:/Docs/C%23%20notes%3F.txt`,
      `${GRAPH}/drive/root:/Docs/C%23%20notes%3F.txt:/content`,
    ]);
    fetchMock.mockClear();
    expect(await asked(readFile("t", "/../../messages/m1"))).toEqual([]);
    expect(await asked(searchFiles("t", "john's", 5))).toEqual([`${GRAPH}/drive/root/search(q='john''s')`]);
  });

  it("keeps a real id whole, and refuses an overlong one", () => {
    expect(decodeURIComponent(idSegment("id", " AAMkAD+b/c== "))).toBe("AAMkAD+b/c==");
    expect(idSegment("id", "a".repeat(2_048))).toHaveLength(2_048);
    expect(() => idSegment("id", "a".repeat(2_049))).toThrow("not a valid value");
  });
});
