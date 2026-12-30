/**
 * Signs the bot's Google account in with SAML SSO, the way a company's identity
 * provider signs its people in, so nobody ever types a password for it.
 *
 * Google Workspace has an SSO profile assigned to the bot account only. Its sign-in
 * page URL is `sso.signInUrl`. When the bot's browser signs in, Google redirects it
 * there with a SAMLRequest; the bot answers that request in its own browser
 * (Chrome request interception, so the URL never has to exist on the network) with an assertion
 * for `sso.email`, signed with the key whose certificate is uploaded to the profile.
 * The key stays in Cloud KMS (signer.ts), and nothing outside the bot's browser can ask for an
 * assertion, which is why there is no HTTP endpoint for this.
 */
import { randomBytes } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { DOMParser } from "@xmldom/xmldom";
import type { BrowserContext, Page } from "playwright-core";
import { SignedXml, type SignatureAlgorithm } from "xml-crypto";
import { log } from "./log.js";
import { type PageTrace, safeUrl } from "./pageTrace.js";
import type { Signer } from "./signer.js";

/** Sign-in failed; the message says what Google showed or what we refused. */
export class SsoError extends Error {
  override readonly name = "SsoError";
}

export interface SsoConfig {
  /** The bot's Google account, e.g. scribe-test@notetaker.xyne.ai. */
  email: string;
  /** "Sign-in page URL" of the Google SSO profile. */
  signInUrl: string;
  /** "IDP entity ID" of the Google SSO profile: the Issuer of our assertions. */
  entityId: string;
  signer: Signer;
  /** PEM; the file uploaded to the Google SSO profile as its verification certificate. */
  certificate: string;
  /**
   * Google's side of the SSO profile, as the Admin console shows it ("Entity ID" and
   * "ACS URL", https://accounts.google.com/samlrp/<profile>/...). When set, the bot
   * answers only AuthnRequests from that profile, so it never signs for another one.
   */
  googleEntityId?: string | undefined;
  googleAcsUrl?: string | undefined;
}

export interface AuthnRequest {
  id: string;
  /** Where Google wants the response posted (its ACS URL). */
  acsUrl: string;
  /** Google's entity ID, the audience of the assertion. */
  issuer: string;
}

const PROTOCOL_NS = "urn:oasis:names:tc:SAML:2.0:protocol";
const ASSERTION_NS = "urn:oasis:names:tc:SAML:2.0:assertion";
const GOOGLE_ACS_HOSTS = new Set(["accounts.google.com", "www.google.com", "google.com"]);
/** How long an assertion stays usable; Google consumes it within seconds. */
const ASSERTION_TTL_MS = 5 * 60_000;
/** Allowed clock difference between the bot and Google. */
const CLOCK_SKEW_MS = 60_000;
/** An AuthnRequest is about 1 KB; a page could send one that inflates to gigabytes. */
const MAX_REQUEST_BYTES = 64 * 1024;
/** One sign-in needs one assertion, or another after a retry; a page asking for more isn't signing in. */
const MAX_ASSERTIONS = 3;

/** True when `url` is a Google ACS URL, the only place the bot posts assertions to. */
export function isGoogleAcs(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && GOOGLE_ACS_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Throws unless `request` comes from our Google SSO profile: the ACS must be Google's,
 * and when the profile's entity ID and ACS URL are configured they must match exactly.
 * The messages name no URL or ID: they are logged, and Security asked to keep the profile's out of logs.
 */
export function checkRequestIsOurs(request: AuthnRequest, sso: Pick<SsoConfig, "googleEntityId" | "googleAcsUrl">): void {
  if (!isGoogleAcs(request.acsUrl)) throw new Error("refusing to sign in: the ACS URL is not Google's");
  if (sso.googleAcsUrl && request.acsUrl !== sso.googleAcsUrl) {
    throw new Error("refusing to sign in: not our SSO profile's ACS URL");
  }
  if (sso.googleEntityId && request.issuer !== sso.googleEntityId) {
    throw new Error("refusing the request: not our SSO profile");
  }
}

/** Same page as the configured sign-in URL, whatever the query. */
export function isSignInUrl(url: URL | string, signInUrl: string): boolean {
  try {
    const a = new URL(url);
    const b = new URL(signInUrl);
    return a.origin === b.origin && a.pathname.replace(/\/+$/, "") === b.pathname.replace(/\/+$/, "");
  } catch {
    return false;
  }
}

/**
 * Reads Google's AuthnRequest. `deflated` for the HTTP-Redirect binding (query
 * string, what Google uses), plain base64 for HTTP-POST.
 */
export function parseAuthnRequest(samlRequest: string, deflated: boolean): AuthnRequest {
  if (samlRequest.length > MAX_REQUEST_BYTES) throw new Error("SAMLRequest is too large");
  const raw = Buffer.from(samlRequest, "base64");
  let xml: string;
  try {
    xml = (deflated ? inflateRawSync(raw, { maxOutputLength: MAX_REQUEST_BYTES }) : raw).toString("utf8");
  } catch {
    throw new Error("SAMLRequest is not valid deflated base64");
  }
  const doc = new DOMParser({ errorHandler: () => undefined }).parseFromString(xml, "text/xml");
  const root = doc.documentElement;
  if (!root || root.localName !== "AuthnRequest" || root.namespaceURI !== PROTOCOL_NS) {
    throw new Error("SAMLRequest is not an AuthnRequest");
  }
  const id = root.getAttribute("ID") ?? "";
  const acsUrl = root.getAttribute("AssertionConsumerServiceURL") ?? "";
  const issuer = root.getElementsByTagNameNS(ASSERTION_NS, "Issuer")[0]?.textContent?.trim() ?? "";
  if (!id || !acsUrl || !issuer) throw new Error("AuthnRequest is missing its ID, ACS URL or Issuer");
  return { id, acsUrl, issuer };
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** SAML instants: UTC, no milliseconds. */
function instant(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function newId(): string {
  return `_${randomBytes(20).toString("hex")}`;
}

const RSA_SHA256 = "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256";

function sign(xml: string, element: "Response" | "Assertion", sso: SsoConfig): Promise<string> {
  const target = element === "Response" ? "/*[local-name(.)='Response']" : "//*[local-name(.)='Assertion']";
  const signer = new SignedXml({
    // The library wants a key to hand to its algorithm; ours signs with sso.signer instead.
    privateKey: "unused",
    publicCert: sso.certificate,
    signatureAlgorithm: RSA_SHA256,
    canonicalizationAlgorithm: "http://www.w3.org/2001/10/xml-exc-c14n#",
  });
  signer.SignatureAlgorithms[RSA_SHA256] = class implements SignatureAlgorithm {
    getAlgorithmName = () => RSA_SHA256;
    verifySignature = () => false;
    getSignature(signedInfo: unknown, _key: unknown, callback?: (error: Error | null, signature?: string) => void): string {
      sso.signer.sign(Buffer.from(String(signedInfo), "utf8")).then(
        (signature) => callback!(null, signature.toString("base64")),
        (error: unknown) => callback!(error instanceof Error ? error : new Error(String(error))),
      );
      return "";
    }
  };
  signer.addReference({
    xpath: target,
    digestAlgorithm: "http://www.w3.org/2001/04/xmlenc#sha256",
    transforms: ["http://www.w3.org/2000/09/xmldsig#enveloped-signature", "http://www.w3.org/2001/10/xml-exc-c14n#"],
  });
  return new Promise((resolve, reject) => {
    // SAML's schema puts the signature right after the element's Issuer.
    const location = { reference: `${target}/*[local-name(.)='Issuer']`, action: "after" as const };
    signer.computeSignature(xml, { prefix: "ds", location }, (error) => (error ? reject(error) : resolve(signer.getSignedXml())));
  });
}

/** A signed SAML Response signing `sso.email` in, base64 for the SAMLResponse form field. */
export async function buildSamlResponse(sso: SsoConfig, request: AuthnRequest, now = Date.now()): Promise<string> {
  const issued = instant(now);
  const notBefore = instant(now - CLOCK_SKEW_MS);
  const notOnOrAfter = instant(now + ASSERTION_TTL_MS);
  const assertionId = newId();
  const issuer = `<saml:Issuer>${escapeXml(sso.entityId)}</saml:Issuer>`;
  const inResponseTo = escapeXml(request.id);
  const acsUrl = escapeXml(request.acsUrl);

  const assertion =
    `<saml:Assertion xmlns:saml="${ASSERTION_NS}" ID="${assertionId}" Version="2.0" IssueInstant="${issued}">` +
    issuer +
    `<saml:Subject>` +
    `<saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${escapeXml(sso.email)}</saml:NameID>` +
    `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">` +
    `<saml:SubjectConfirmationData InResponseTo="${inResponseTo}" NotOnOrAfter="${notOnOrAfter}" Recipient="${acsUrl}"/>` +
    `</saml:SubjectConfirmation>` +
    `</saml:Subject>` +
    `<saml:Conditions NotBefore="${notBefore}" NotOnOrAfter="${notOnOrAfter}">` +
    `<saml:AudienceRestriction><saml:Audience>${escapeXml(request.issuer)}</saml:Audience></saml:AudienceRestriction>` +
    `</saml:Conditions>` +
    `<saml:AuthnStatement AuthnInstant="${issued}" SessionIndex="${assertionId}">` +
    `<saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext>` +
    `</saml:AuthnStatement>` +
    `</saml:Assertion>`;

  const response =
    `<samlp:Response xmlns:samlp="${PROTOCOL_NS}" xmlns:saml="${ASSERTION_NS}" ID="${newId()}" Version="2.0" ` +
    `IssueInstant="${issued}" Destination="${acsUrl}" InResponseTo="${inResponseTo}">` +
    issuer +
    `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>` +
    assertion +
    `</samlp:Response>`;

  // Both signed, as identity providers usually do: Google accepts either.
  const signed = await sign(await sign(response, "Assertion", sso), "Response", sso);
  return Buffer.from(signed, "utf8").toString("base64");
}

/** HTML that posts the response to Google, as an identity provider's page would. */
export function autoPostPage(acsUrl: string, samlResponse: string, relayState: string | null): string {
  const relay = relayState ? `<input type="hidden" name="RelayState" value="${escapeXml(relayState)}">` : "";
  return (
    `<!doctype html><html><head><meta charset="utf-8"><title>Signing in…</title></head>` +
    `<body onload="document.forms[0].submit()">` +
    `<form method="post" action="${escapeXml(acsUrl)}">` +
    `<input type="hidden" name="SAMLResponse" value="${samlResponse}">${relay}` +
    `<noscript><button type="submit">Continue</button></noscript>` +
    `</form></body></html>`
  );
}

/** What Chrome tells us about a request it paused (CDP Fetch.requestPaused). */
interface PausedRequest {
  requestId: string;
  request: { url: string; method: string; postData?: string };
}

/** Pulls SAMLRequest and RelayState out of a request to the sign-in page. */
function samlParams(request: PausedRequest["request"]): { samlRequest: string | null; relayState: string | null; deflated: boolean } {
  if (request.method === "POST") {
    const form = new URLSearchParams(request.postData ?? "");
    return { samlRequest: form.get("SAMLRequest"), relayState: form.get("RelayState"), deflated: false };
  }
  const url = new URL(request.url);
  return { samlRequest: url.searchParams.get("SAMLRequest"), relayState: url.searchParams.get("RelayState"), deflated: true };
}

/**
 * Answers Google's SSO redirects in this page. Uses Chrome's own request
 * interception (CDP Fetch): Playwright's routes don't see requests a redirect
 * leads to, and Google reaches the sign-in page by redirecting. Returns the last
 * problem answering one, if any, for error messages.
 */
export async function installSsoResponder(page: Page, sso: SsoConfig): Promise<() => string | null> {
  let lastError: string | null = null;
  let issued = 0;
  const cdp = await page.context().newCDPSession(page);
  const respond = (requestId: string, status: number, contentType: string, body: string) =>
    cdp.send("Fetch.fulfillRequest", {
      requestId,
      responseCode: status,
      responseHeaders: [
        { name: "Content-Type", value: contentType },
        { name: "Cache-Control", value: "no-store" },
      ],
      body: Buffer.from(body, "utf8").toString("base64"),
    });

  cdp.on("Fetch.requestPaused", (event: PausedRequest) => {
    void (async () => {
      // Everything on the sign-in host is ours: nothing there may reach the network.
      if (!isSignInUrl(event.request.url, sso.signInUrl)) {
        await respond(event.requestId, 404, "text/plain; charset=utf-8", "Not found");
        return;
      }
      try {
        const { samlRequest, relayState, deflated } = samlParams(event.request);
        if (!samlRequest) throw new Error("Google's redirect has no SAMLRequest");
        const request = parseAuthnRequest(samlRequest, deflated);
        checkRequestIsOurs(request, sso);
        if (++issued > MAX_ASSERTIONS) throw new Error("too many sign-ins in one session");
        const body = autoPostPage(request.acsUrl, await buildSamlResponse(sso, request), relayState);
        // Not the audience: the profile's Entity ID stays out of logs (Security's ask).
        log.info("sso_assertion_issued", { email: sso.email });
        await respond(event.requestId, 200, "text/html; charset=utf-8", body);
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        log.warn("sso_request_rejected", { error: lastError });
        await respond(event.requestId, 400, "text/plain; charset=utf-8", `SSO failed: ${lastError}`);
      }
    })().catch(() => undefined);
  });
  await cdp.send("Fetch.enable", {
    patterns: [{ urlPattern: `${new URL(sso.signInUrl).origin}/*`, requestStage: "Request" }],
  });
  return () => lastError;
}

// Pages Google can show between the email step and the signed-in redirect.
const NEXT_BUTTON = /^next$/i;
const INTERSTITIAL_BUTTON = /^(i understand|accept|not now)$/i;

async function visible(page: Page, selector: string): Promise<boolean> {
  return page.locator(selector).first().isVisible().catch(() => false);
}

async function clickButton(page: Page, name: RegExp): Promise<boolean> {
  const button = page.getByRole("button", { name }).first();
  if (!(await button.isVisible().catch(() => false))) return false;
  await button.click({ timeout: 5_000 }).catch(() => undefined);
  return true;
}

async function hasGoogleSession(context: BrowserContext): Promise<boolean> {
  const cookies = await context.cookies("https://accounts.google.com").catch(() => []);
  return cookies.some((cookie) => cookie.name === "SID" || cookie.name === "__Secure-1PSID");
}

/**
 * Signs the bot account in to Google, ending on `continueUrl`. Every step is
 * automatic: Google asks for the email, hands over to the SSO responder, and comes
 * back signed in. Throws SsoError with what went wrong.
 *
 * Logs each sign-in screen it sees (`sso_page`: where, the screen's heading and its
 * buttons, on Google's pages only) and what it does there (`sso_action`), so a stuck
 * sign-in shows where. `trace` (pageTrace.ts) names the failed load when Chrome ends
 * on its own error page.
 */
export async function signInWithSso(
  page: Page,
  sso: SsoConfig,
  continueUrl: string,
  lastSsoError: () => string | null,
  timeoutMs = 60_000,
  trace: { fields?: Record<string, unknown>; page?: PageTrace } = {},
): Promise<void> {
  const fields = trace.fields ?? {};
  const fail = (message: string): never => {
    throw new SsoError(message);
  };
  const start = new URL("https://accounts.google.com/ServiceLogin");
  start.searchParams.set("continue", continueUrl);
  start.searchParams.set("Email", sso.email);
  await page.goto(start.toString(), { waitUntil: "domcontentloaded", timeout: 60_000 });

  const deadline = Date.now() + timeoutMs;
  let samlrpPolls = 0;
  let lastScreen = "";
  let screen: SignInScreen = { url: safeUrl(page.url()) };
  while (Date.now() < deadline) {
    const url = new URL(page.url());
    screen = await describeScreen(page, url);
    const screenKey = JSON.stringify(screen);
    if (screenKey !== lastScreen) {
      lastScreen = screenKey;
      log.info("sso_page", { ...fields, screen });
    }
    if (url.hostname !== "accounts.google.com" && !isSignInUrl(url, sso.signInUrl) && (await hasGoogleSession(page.context()))) {
      log.info("sso_signed_in", { email: sso.email });
      return;
    }
    const ssoError = lastSsoError();
    if (ssoError) fail(`The SSO sign-in page could not answer Google: ${ssoError}`);

    if (url.hostname === "accounts.google.com") {
      if (url.pathname.includes("/challenge/pwd") || (await visible(page, 'input[type="password"]:visible'))) {
        fail(`Google asked for ${sso.email}'s password: the Google SSO profile isn't assigned to that account`);
      }
      if (url.pathname.includes("/signin/rejected")) {
        fail("Google refused to sign in from this browser (it must run headed, not headless)");
      }
      if (url.pathname.includes("/challenge/")) {
        fail(`Google asked ${sso.email} to verify it's them: turn off post-SSO verification for SSO profile users`);
      }
      const text = (await page.locator("body").innerText({ timeout: 2_000 }).catch(() => "")).slice(0, 2_000);
      if (/couldn.t find your google account/i.test(text)) fail(`Google has no account ${sso.email}`);
      if (/type the text you hear or see/i.test(text)) {
        fail("Google showed a CAPTCHA (too many sign-ins from this network); it clears after a while");
      }
      if (/this account (has been|is) disabled|account disabled/i.test(text)) fail(`Google says ${sso.email} is disabled`);
      // Google passes straight through its SAML endpoint; staying there means it is
      // showing an error for our assertion (certificate or entity ID don't match).
      samlrpPolls = url.pathname.includes("/samlrp/") ? samlrpPolls + 1 : 0;
      if (samlrpPolls >= 3) {
        const shown = text.trim().split("\n").filter(Boolean).slice(0, 2).join(" ");
        fail(`Google rejected the SSO sign-in: ${shown || "no message"}. Check the profile's certificate and entity ID`);
      }
      // The email step: a box to fill, or (with the email already in the URL) just "Next".
      const email = page.locator('input[type="email"]:visible').first();
      const emailVisible = await email.isVisible().catch(() => false);
      if (emailVisible && (await email.inputValue().catch(() => "")) !== sso.email) {
        await email.fill(sso.email);
        log.info("sso_action", { ...fields, action: "filled_email" });
      }
      if (emailVisible || url.pathname.includes("/identifier")) {
        if (await clickButton(page, NEXT_BUTTON)) log.info("sso_action", { ...fields, action: "clicked_next" });
      } else if (await clickButton(page, INTERSTITIAL_BUTTON)) {
        log.info("sso_action", { ...fields, action: "clicked_interstitial" });
      }
    }
    await page.waitForTimeout(1_000).catch(() => undefined);
  }
  fail(`Google sign-in for ${sso.email} did not finish: ${stuckOn(screen, trace.page?.lastFailure() ?? null)}`);
}

const DESCRIBE_SCREEN = `(() => {
  const text = (el) => {
    const box = el && el.getBoundingClientRect();
    return box && box.width > 0 && box.height > 0 ? (el.innerText || "").trim() : "";
  };
  const buttons = [...document.querySelectorAll('button, [role="button"]')].map(text).filter(Boolean);
  return { heading: text(document.querySelector("h1")), buttons };
})()`;

/** What a sign-in screen shows, as logged: on Google's pages, its heading and buttons too. */
interface SignInScreen {
  url: string;
  heading?: string;
  buttons?: string[];
}

/**
 * Google's sign-in screens name what they want in their heading ("Verify it's you",
 * "Welcome to your new account") and buttons; they show nothing private but the bot's
 * own account. Other pages (the bot's sign-in page, Meet) are described by URL only.
 */
async function describeScreen(page: Page, url: URL): Promise<SignInScreen> {
  const where = safeUrl(url.toString());
  if (url.hostname !== "accounts.google.com") return { url: where };
  // A string, not a function: under tsx a function can arrive in the page with helpers it lacks.
  const shown = await page
    .evaluate<{ heading: string; buttons: string[] }>(DESCRIBE_SCREEN)
    .catch(() => ({ heading: "", buttons: [] as string[] }));
  return {
    url: where,
    heading: shown.heading.replace(/\s+/g, " ").slice(0, 100),
    buttons: [...new Set(shown.buttons.map((b) => b.replace(/\s+/g, " ").slice(0, 40)))].slice(0, 8),
  };
}

/** Where a sign-in that timed out stopped, for its error message. */
export function stuckOn(screen: SignInScreen, failure: { url: string; error: string } | null): string {
  if (screen.url.startsWith("chrome-error:")) {
    return failure
      ? `Chrome could not load ${failure.url} (${failure.error})`
      : "stuck on Chrome's error page (no failed load recorded)";
  }
  return `stuck on ${screen.url}${screen.heading ? ` ("${screen.heading}")` : ""}`;
}
