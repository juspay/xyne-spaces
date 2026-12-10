# meet-bot: Xyne Automatic

The Xyne Automatic notetaker bot. So far this is only its Google sign-in: joining
meetings and streaming audio come next.

## Google sign-in (SSO)

The bot has its own Google account (`scribe@notetaker.xyne.ai`; `scribe-test@` for
testing), in an OU of its own. A Google SSO profile is assigned to that OU only. The
bot acts as the profile's identity provider *inside its own Chrome*: when Google
redirects to the profile's sign-in page URL, Chrome request interception answers with
a signed SAML response for `SSO_EMAIL`. The sign-in URL never exists on the network,
so nothing outside the bot's browser can ask for an assertion.

```
bot's Chrome → accounts.google.com (email) → "this account uses SSO"
  → SSO_SIGN_IN_URL?SAMLRequest=…   ← answered in the bot's Chrome (src/sso.ts)
  → signed response posted to the profile's ACS URL → signed in
```

The bot only answers requests from the configured profile (`SSO_GOOGLE_ENTITY_ID`,
`SSO_GOOGLE_ACS_URL`), signs in only `SSO_EMAIL`, and each assertion is valid for 5
minutes.

### Check it

```bash
cp apps/meet-bot/.env.example apps/meet-bot/.env   # fill in the profile's values
pnpm --filter meet-bot sso:check                   # opens Chrome, signs in, exits
```

`sso:check` reports what went wrong if Google shows a password page (profile not
assigned to the account's OU), a verification challenge (post-SSO verification still
on), or rejects the response (certificate, IDP entity ID or sign-in URL don't match the
profile).

The key pair lives in `apps/meet-bot/sso/` (git-ignored). Only the certificate goes to
Google. Whoever holds `idp-key.pem` can sign in as the bot: production will sign with
a non-exportable Cloud KMS key instead.
