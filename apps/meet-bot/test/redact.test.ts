import { afterEach, describe, expect, it, vi } from "vitest";
import { log } from "../src/log.js";
import { redact } from "../src/redact.js";

describe("redact", () => {
  it("cuts the query and fragment off every URL in an error", () => {
    const error = 'page.goto: net::ERR_FAILED at https://accounts.google.com/ServiceLogin?continue=x&Email=a%40b.c#f\n  - navigating to "https://sso.x.internal/saml/sign-in?SAMLRequest=abc&RelayState=xyz", waiting';
    expect(redact(error)).toBe(
      'page.goto: net::ERR_FAILED at https://accounts.google.com/ServiceLogin\n  - navigating to "https://sso.x.internal/saml/sign-in", waiting',
    );
  });

  it("removes LiveKit's access token, wherever it is", () => {
    // Built here, so secret scanners don't take it for a real one.
    const jwt = ["eyJh", "eyJz", "sig-_x"].join(".");
    expect(redact(`connect wss://lk.example/rtc?access_token=${jwt} failed`)).toBe("connect wss://lk.example/rtc failed");
    expect(redact(`bad token ${jwt}`)).toBe("bad token [token]");
    expect(redact("authorization: Bearer abc.def")).toBe("authorization: Bearer [token]");
  });

  it("removes emails, URL credentials and the SSO profile's id", () => {
    expect(redact("Google has no account jane.doe@example.com")).toBe("Google has no account [email]");
    expect(redact("via http://user:pw@proxy.internal:3128")).toBe("via http://proxy.internal:3128");
    expect(redact("https://accounts.google.com/samlrp/01abc/acs")).toBe("https://accounts.google.com/samlrp/…/acs");
  });

  it("leaves ordinary messages and URLs alone", () => {
    for (const text of ["Could not find Meet's join button", "http://xyne-backend.xyne-apps.svc.cluster.local", "relay/tls", "connected:null"]) {
      expect(redact(text)).toBe(text);
    }
  });
});

describe("log", () => {
  afterEach(() => vi.restoreAllMocks());

  it("redacts every field, nested ones too", () => {
    const write = vi.spyOn(console, "error").mockImplementation(() => undefined);
    log.warn("x", { error: "wss://h/rtc?access_token=secret", list: ["a@b.com"], n: 1 });
    expect(JSON.parse(write.mock.calls[0]![0] as string)).toMatchObject({ error: "wss://h/rtc", list: ["[email]"], n: 1 });
  });
});
