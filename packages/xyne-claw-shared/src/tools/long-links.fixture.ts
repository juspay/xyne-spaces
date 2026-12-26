/**
 * Links as real services write them, for tests. Every value is invented: ids and opaque values
 * come from a hash of `seed`.
 */
import { createHash } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { findSensitiveText } from "./web-egress-guard.js";

export function longLinks(seed = "links") {
  const bytes = (label: string, n: number) =>
    Buffer.concat(Array.from({ length: Math.ceil(n / 32) }, (_, i) => createHash("sha256").update(`${seed}/${label}/${i}`).digest())).subarray(0, n);
  const b64 = (label: string, n: number) => bytes(label, n).toString("base64url");
  const hex = (label: string, n: number) => bytes(label, n).toString("hex");
  const uuid = (label: string) => hex(label, 16).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  const link = (base: string, params: Record<string, string>) => `${base}?${new URLSearchParams(params)}`;
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const jwt = (label: string) => `${part({ alg: "RS256", typ: "JWT", kid: hex(`${label}-kid`, 8) })}.${part({ iss: "https://login.example.com/", aud: uuid(`${label}-aud`), sub: hex(`${label}-sub`, 12), nonce: b64(`${label}-nonce`, 24) })}.${b64(`${label}-sig`, 256)}`;

  const oauth = {
    response_type: "code",
    client_id: uuid("client"),
    redirect_uri: "https://app.example.com/auth/callback",
    scope: "openid profile email offline_access",
    state: b64("state", 48),
    nonce: b64("nonce", 32),
    code_challenge: b64("challenge", 32),
    code_challenge_method: "S256",
  };
  const authnRequest =
    `<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_${hex("saml", 20)}" Version="2.0" IssueInstant="2026-12-27T10:15:00Z" ` +
    `Destination="https://idp.example.com/app/${hex("saml-app", 10)}/sso/saml" ProtocolBinding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" AssertionConsumerServiceURL="https://app.example.com/saml/acs">` +
    `<saml:Issuer>https://app.example.com/saml/metadata</saml:Issuer><samlp:NameIDPolicy Format="urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified" AllowCreate="true"/>` +
    `<samlp:RequestedAuthnContext Comparison="exact"><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></samlp:RequestedAuthnContext></samlp:AuthnRequest>`;
  const grafanaPanes = {
    a1b: {
      datasource: "prometheus-main",
      queries: ["http_requests_total", "http_request_errors_total", "http_request_duration_seconds_bucket"].map((metric, i) => ({
        refId: "ABC"[i],
        expr: `sum by (service, status) (rate(${metric}{namespace="checkout", cluster="primary", status=~"5.."}[5m]))`,
        range: true,
        datasource: { type: "prometheus", uid: "prometheus-main" },
      })),
      range: { from: "now-6h", to: "now" },
    },
  };
  const kibanaFilters = ["service.name", "log.level", "kubernetes.namespace", "http.response.status_code"]
    .map((field, i) => `('$state':(store:appState),meta:(alias:!n,disabled:!f,index:'${uuid("index")}',key:${field},negate:!f,params:(query:value-${i}),type:phrase),query:(match_phrase:(${field}:value-${i})))`)
    .join(",");
  const metabase = {
    dataset_query: { type: "query", database: 4, query: { "source-table": 37, aggregation: [["count"]], breakout: [["field", 211, { "temporal-unit": "month" }]], filter: ["and", ["time-interval", ["field", 211, null], -12, "month"], ["=", ["field", 215, null], "completed", "refunded"]] } },
    display: "line",
    visualization_settings: { "graph.dimensions": ["CREATED_AT"], "graph.metrics": ["count"] },
  };

  let project = 200_000_000_000;
  while (!findSensitiveText(String(project), "url", [])) project++;
  const googleClientId = `${project}-${hex("google-client", 16)}.apps.googleusercontent.com`;

  return {
    /** Short links with only the one parameter sign-in pages are given. */
    signIn: {
      login_hint: "https://login.example.com/authorize?login_hint=someone%40example.org",
      sessionid: `https://login.microsoftonline.com/common/reprocess?sessionid=${uuid("ms-session")}`,
      client_id: `https://accounts.google.com/o/oauth2/v2/auth?client_id=${googleClientId}`,
    },
    open: {
      "OAuth authorize": link("https://login.example.com/oauth2/authorize", oauth),
      "OAuth callback": link("https://app.example.com/auth/callback", { code: b64("code", 96), state: oauth.state, session_state: uuid("session"), iss: "https://login.example.com/" }),
      "SAML redirect, signed": link(`https://idp.example.com/app/${hex("saml-app", 10)}/sso/saml`, {
        SAMLRequest: deflateRawSync(authnRequest).toString("base64"),
        RelayState: `https://app.example.com/reports/monthly?view=summary&return=${b64("relay", 48)}`,
        SigAlg: "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256",
        Signature: bytes("saml-sig", 256).toString("base64"),
      }),
      "Google sign-in": link("https://accounts.google.com/v3/signin/identifier", {
        continue: link("https://accounts.google.com/signin/oauth/consent", { authuser: "unknown", part: b64("google-part", 330), flowName: "GeneralOAuthFlow", as: b64("google-as", 32) }),
        client_id: `100000000001-${hex("google-client", 16)}.apps.googleusercontent.com`,
        scope: "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/calendar.readonly openid",
        flowName: "GeneralOAuthFlow",
        ifkv: b64("google-ifkv", 90),
        dsh: "S-1000000001:1700000000000001",
      }),
      "Microsoft sign-in": link(`https://login.microsoftonline.com/${uuid("tenant")}/oauth2/v2.0/authorize`, { ...oauth, state: b64("ms-state", 1200), response_mode: "form_post", claims: JSON.stringify({ access_token: { xms_cc: { values: ["CP1"] } } }), "client-request-id": uuid("ms-request"), "x-client-SKU": "msal.js.browser", "x-client-VER": "3.10.0" }),
      "Microsoft sign-in, second step": link(`https://login.microsoftonline.com/${uuid("tenant")}/reprocess`, { ctx: b64("ms-ctx", 1500), sessionid: uuid("ms-session"), sso_reload: "true", "client-request-id": uuid("ms-request") }),
      "OAuth authorize with a login hint": link("https://login.example.com/oauth2/authorize", { ...oauth, login_hint: "someone@example.org" }),
      "Google sign-in, a number that reads as an identity number": link("https://accounts.google.com/o/oauth2/v2/auth", { ...oauth, client_id: googleClientId }),
      "Grafana dashboard": `https://grafana.example.com/d/${b64("grafana", 9)}/checkout-overview?${new URLSearchParams([["orgId", "1"], ["from", "1700000000000"], ["to", "1700086400000"], ["timezone", "browser"], ...["checkout", "payments", "refunds", "ledger", "notifications"].map((s): [string, string] => ["var-service", s]), ["var-cluster", "primary"], ["var-status", "5.."], ["refresh", "30s"]])}`,
      "Grafana explore": link("https://grafana.example.com/explore", { schemaVersion: "1", panes: JSON.stringify(grafanaPanes), orgId: "1" }),
      "Kibana discover": `https://kibana.example.com/app/discover#/?_g=(filters:!(),refreshInterval:(pause:!t,value:60000),time:(from:now-24h,to:now))&_a=(columns:!(service.name,log.level,message,trace.id),filters:!(${kibanaFilters}),index:'${uuid("index")}',interval:auto,query:(language:kuery,query:'message%20:%20%22connection%20reset%22%20and%20not%20service.name%20:%20health'),sort:!(!('@timestamp',desc)))`,
      "Metabase question": `https://metabase.example.com/question#${Buffer.from(JSON.stringify(metabase)).toString("base64")}`,
      "long search": link("https://www.google.com/search", { q: "how to configure postgres logical replication slots with multiple subscribers and avoid wal growth when one subscriber is offline for several days site:postgresql.org OR site:stackoverflow.com", tbs: "qdr:y", hl: "en", ei: b64("search", 18), sclient: "gws-wiz-serp" }),
      "GitHub compare": link(`https://github.com/example/project/compare/${hex("base", 20)}...contributor:project:feature/replication-slot-monitoring-and-alerts`, { expand: "1", title: "Add replication slot monitoring", body: "## What changed\n\nAdds a monitor for replication slots that fall behind, with a configurable threshold.\n\n## How it was tested\n\nUnit tests, and a manual run against two subscribers.", labels: "enhancement,monitoring" }),
    },
    // These carry a credential.
    refused: {
      "presigned S3 link": link("https://example-bucket.s3.eu-west-1.amazonaws.com/reports/2026/summary.pdf", {
        "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
        "X-Amz-Credential": `${["AK", "IA"].join("")}${hex("aws", 8).toUpperCase()}/20261227/eu-west-1/s3/aws4_request`,
        "X-Amz-Date": "20261227T101500Z",
        "X-Amz-Expires": "3600",
        "X-Amz-SignedHeaders": "host",
        "X-Amz-Signature": hex("aws-sig", 32),
      }),
      "sign-in callback with a token": `https://app.example.com/auth/callback#${new URLSearchParams({ id_token: jwt("id"), state: oauth.state })}`,
      "OAuth authorize with a JWT as state": link("https://login.example.com/oauth2/authorize", { ...oauth, state: jwt("state") }),
    },
  };
}
