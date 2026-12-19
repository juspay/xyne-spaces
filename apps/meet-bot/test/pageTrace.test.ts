import { describe, expect, it } from "vitest";
import { safeUrl } from "../src/pageTrace.js";

describe("safeUrl", () => {
  it("keeps scheme, host and path only: no query strings or fragments", () => {
    expect(safeUrl("https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fmeet.google.com&Email=a%40b.c#x")).toBe(
      "https://accounts.google.com/ServiceLogin",
    );
    expect(safeUrl("https://sso.example.internal/saml/sign-in?SAMLRequest=abc&RelayState=xyz")).toBe(
      "https://sso.example.internal/saml/sign-in",
    );
  });

  it("masks the SSO profile's id in Google's SAML paths", () => {
    expect(safeUrl("https://accounts.google.com/samlrp/01sk02k816qms5c/acs")).toBe("https://accounts.google.com/samlrp/…/acs");
  });

  it("keeps Chrome's error page recognisable", () => {
    expect(safeUrl("chrome-error://chromewebdata/")).toBe("chrome-error://chromewebdata/");
  });

  it("names the scheme only for about:, data: and blob: URLs", () => {
    expect(safeUrl("about:blank")).toBe("about:");
    expect(safeUrl("data:text/html,<b>secret</b>")).toBe("data:");
  });

  it("does not throw on garbage", () => {
    expect(safeUrl("not a url")).toBe("(unparseable url)");
  });
});
