import { generateKeyPairSync, X509Certificate } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { DOMParser } from "@xmldom/xmldom";
import { SignedXml } from "xml-crypto";
import { describe, expect, it } from "vitest";
import { selfSigned } from "../src/certificate.js";
import { localSigner } from "../src/signer.js";
import {
  autoPostPage,
  buildSamlResponse,
  checkRequestIsOurs,
  isGoogleAcs,
  isSignInUrl,
  parseAuthnRequest,
  type SsoConfig,
  stuckOn,
} from "../src/sso.js";

// A throwaway key pair per run: committing one would trip the secret scanner.
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const signer = localSigner(pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString());
const certificate = await selfSigned("meet-bot test", pair.publicKey, signer, 365);

describe("selfSigned", () => {
  it("makes the key's own certificate, good for the days asked", () => {
    const cert = new X509Certificate(certificate);
    expect(cert.verify(pair.publicKey)).toBe(true);
    expect(cert.checkIssued(cert)).toBe(true);
    expect(cert.publicKey.equals(pair.publicKey)).toBe(true);
    expect(cert.subject).toBe("CN=meet-bot test");
    expect(Math.round((Date.parse(cert.validTo) - Date.parse(cert.validFrom)) / 86_400_000)).toBe(365);
  });
});

const ACS = "https://accounts.google.com/samlrp/abc123/acs";

function authnRequestXml(acs = ACS): string {
  return (
    `<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" ID="req-1&lt;x" Version="2.0" ` +
    `IssueInstant="2026-10-21T10:00:00Z" ProtocolBinding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" ` +
    `AssertionConsumerServiceURL="${acs}">` +
    `<saml:Issuer xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">https://accounts.google.com/samlrp/abc123</saml:Issuer>` +
    `<samlp:NameIDPolicy AllowCreate="true" Format="urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified"/>` +
    `</samlp:AuthnRequest>`
  );
}

const redirectEncoded = (xml: string) => deflateRawSync(Buffer.from(xml)).toString("base64");

describe("parseAuthnRequest", () => {
  it("reads Google's redirect-binding request", () => {
    expect(parseAuthnRequest(redirectEncoded(authnRequestXml()), true)).toEqual({
      id: "req-1<x",
      acsUrl: ACS,
      issuer: "https://accounts.google.com/samlrp/abc123",
    });
  });

  it("reads a POST-binding request", () => {
    const encoded = Buffer.from(authnRequestXml()).toString("base64");
    expect(parseAuthnRequest(encoded, false).acsUrl).toBe(ACS);
  });

  it("doesn't inflate a request that would fill the memory", () => {
    expect(() => parseAuthnRequest(redirectEncoded("x".repeat(5_000_000)), true)).toThrow("not valid deflated");
    expect(() => parseAuthnRequest("A".repeat(100_000), true)).toThrow("too large");
  });

  it("rejects anything that isn't an AuthnRequest", () => {
    expect(() => parseAuthnRequest("not base64 deflate", true)).toThrow();
    expect(() => parseAuthnRequest(redirectEncoded("<foo/>"), true)).toThrow(/not an AuthnRequest/);
  });
});

describe("URL checks", () => {
  it("only posts to Google", () => {
    expect(isGoogleAcs(ACS)).toBe(true);
    expect(isGoogleAcs("https://www.google.com/a/juspay.in/acs")).toBe(true);
    expect(isGoogleAcs("http://accounts.google.com/samlrp/x/acs")).toBe(false);
    expect(isGoogleAcs("https://accounts.google.com.evil.example/acs")).toBe(false);
    expect(isGoogleAcs("https://evil.example/acs")).toBe(false);
  });

  it("matches the sign-in page whatever the query", () => {
    const signIn = "https://sso.example.internal/saml/sign-in";
    expect(isSignInUrl(`${signIn}?SAMLRequest=x&RelayState=y`, signIn)).toBe(true);
    expect(isSignInUrl(`${signIn}/`, signIn)).toBe(true);
    expect(isSignInUrl("https://sso.example.internal/other", signIn)).toBe(false);
    expect(isSignInUrl("https://evil.example/saml/sign-in", signIn)).toBe(false);
  });
});

describe("checkRequestIsOurs", () => {
  const request = { id: "req-1", acsUrl: ACS, issuer: "https://accounts.google.com/samlrp/abc123" };
  const pinned = { googleEntityId: "https://accounts.google.com/samlrp/abc123", googleAcsUrl: ACS };

  it("accepts a request from our SSO profile", () => {
    expect(() => checkRequestIsOurs(request, pinned)).not.toThrow();
  });

  it("refuses another Google SSO profile", () => {
    const other = { id: "req-1", acsUrl: "https://accounts.google.com/samlrp/other/acs", issuer: "https://accounts.google.com/samlrp/other" };
    expect(() => checkRequestIsOurs(other, pinned)).toThrow(/ACS URL/);
    expect(() => checkRequestIsOurs({ ...request, issuer: other.issuer }, pinned)).toThrow(/not our SSO profile/);
  });

  it("refuses anything that isn't Google, pinned or not", () => {
    expect(() => checkRequestIsOurs({ ...request, acsUrl: "https://evil.example/acs" }, {})).toThrow(/not Google/);
  });

  it("names no URL or ID when it refuses (its messages are logged)", () => {
    const refusals = [
      { ...request, acsUrl: "https://evil.example/acs" },
      { ...request, acsUrl: "https://accounts.google.com/samlrp/other/acs" },
      { ...request, issuer: "https://accounts.google.com/samlrp/other" },
    ];
    for (const refused of refusals) {
      let message = "";
      try {
        checkRequestIsOurs(refused, pinned);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/^refusing/);
      expect(message).not.toMatch(/https?:|samlrp/);
    }
  });
});

describe("buildSamlResponse", async () => {
  const sso: SsoConfig = {
    email: "notetaker@example.com",
    signInUrl: "https://sso.example.internal/saml/sign-in",
    entityId: "https://sso.example.internal/saml/sign-in",
    signer,
    certificate,
  };
  const request = { id: "req-1", acsUrl: ACS, issuer: "https://accounts.google.com/samlrp/abc123" };
  const now = Date.parse("2026-10-21T10:00:00Z");
  const xml = Buffer.from(await buildSamlResponse(sso, request, now), "base64").toString("utf8");
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  const one = (name: string) => doc.getElementsByTagNameNS("*", name)[0];

  function verify(signed: string, signatureIndex: number): boolean {
    const verifier = new SignedXml({ publicCert: certificate });
    const parsed = new DOMParser().parseFromString(signed, "text/xml");
    const signature = parsed.getElementsByTagNameNS("http://www.w3.org/2000/09/xmldsig#", "Signature")[signatureIndex];
    if (!signature) throw new Error("no signature");
    verifier.loadSignature(signature);
    return verifier.checkSignature(signed);
  }

  it("signs the response and the assertion with the configured key", () => {
    expect(doc.getElementsByTagNameNS("http://www.w3.org/2000/09/xmldsig#", "Signature")).toHaveLength(2);
    expect(verify(xml, 0)).toBe(true);
    expect(verify(xml, 1)).toBe(true);
  });

  it("puts each signature right after its Issuer, as SAML's schema requires", () => {
    for (const name of ["Response", "Assertion"]) {
      const element = one(name)!;
      const children = Array.from(element.childNodes).filter((n) => n.nodeType === 1) as Element[];
      expect(children.slice(0, 2).map((c) => c.localName)).toEqual(["Issuer", "Signature"]);
    }
  });

  it("signs in the bot account, for Google, in answer to this request", () => {
    expect(one("Response")!.getAttribute("Destination")).toBe(ACS);
    expect(one("Response")!.getAttribute("InResponseTo")).toBe("req-1");
    expect(one("Issuer")!.textContent).toBe(sso.entityId);
    expect(one("StatusCode")!.getAttribute("Value")).toBe("urn:oasis:names:tc:SAML:2.0:status:Success");
    expect(one("NameID")!.textContent).toBe("notetaker@example.com");
    expect(one("NameID")!.getAttribute("Format")).toBe("urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress");
    expect(one("Audience")!.textContent).toBe(request.issuer);
    const confirmation = one("SubjectConfirmationData")!;
    expect(confirmation.getAttribute("Recipient")).toBe(ACS);
    expect(confirmation.getAttribute("InResponseTo")).toBe("req-1");
  });

  it("is only valid for a few minutes around now", () => {
    const conditions = one("Conditions")!;
    expect(conditions.getAttribute("NotBefore")).toBe("2026-10-21T09:59:00Z");
    expect(conditions.getAttribute("NotOnOrAfter")).toBe("2026-10-21T10:05:00Z");
  });

  it("fails verification when tampered with", () => {
    const forged = xml.replace("notetaker@example.com", "someone-else@example.com");
    const valid = (index: number) => {
      try {
        return verify(forged, index);
      } catch {
        return false;
      }
    };
    expect(valid(0)).toBe(false);
    expect(valid(1)).toBe(false);
  });

  it("fails when the key can't be used, rather than answer unsigned", async () => {
    const broken = { ...sso, signer: { sign: async () => Promise.reject(new Error("PERMISSION_DENIED")) } };
    await expect(buildSamlResponse(broken, request, now)).rejects.toThrow("PERMISSION_DENIED");
  });

  it("escapes values from the request", async () => {
    const tricky = await buildSamlResponse(sso, { ...request, id: 'a"><x y="' }, now);
    const parsed = new DOMParser().parseFromString(Buffer.from(tricky, "base64").toString("utf8"), "text/xml");
    expect(parsed.getElementsByTagNameNS("*", "Response")[0]!.getAttribute("InResponseTo")).toBe('a"><x y="');
  });
});

describe("autoPostPage", () => {
  it("posts the response and relay state to the ACS URL", () => {
    const html = autoPostPage(ACS, "UkVTUE9OU0U=", 'state"&');
    expect(html).toContain(`action="${ACS}"`);
    expect(html).toContain('name="SAMLResponse" value="UkVTUE9OU0U="');
    expect(html).toContain('name="RelayState" value="state&quot;&amp;"');
  });
});

describe("stuckOn", () => {
  it("names the load that failed when Chrome shows its own error page", () => {
    expect(
      stuckOn({ url: "chrome-error://chromewebdata/" }, { url: "https://accounts.google.co.in/accounts/SetSID", error: "net::ERR_TUNNEL_CONNECTION_FAILED" }),
    ).toBe("Chrome could not load https://accounts.google.co.in/accounts/SetSID (net::ERR_TUNNEL_CONNECTION_FAILED)");
    expect(stuckOn({ url: "chrome-error://chromewebdata/" }, null)).toMatch(/error page/);
  });

  it("names Google's screen by its heading", () => {
    expect(stuckOn({ url: "https://accounts.google.com/speedbump/x", heading: "Welcome to your new account" }, null)).toBe(
      'stuck on https://accounts.google.com/speedbump/x ("Welcome to your new account")',
    );
  });
});
