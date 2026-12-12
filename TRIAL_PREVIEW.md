# PixelCraft Payroll trial preview

The full Suneth Payroll app with trial onboarding runs at http://127.0.0.1:4185/. The trial entry point is http://127.0.0.1:4185/signup. The normal workspace on port 4183 uses its existing application and data. Port 4185 uses a separate SQLite file at work/trial-preview-runtime/preview.sqlite and separate browser-origin storage. Do not load real payroll into the preview.

| Plan | Marketing link | Rs per month if manually activated | Employee cap |
| --- | --- | ---: | ---: |
| Starter | http://127.0.0.1:4185/signup?plan=starter | 2,000 | 10 |
| Growth | http://127.0.0.1:4185/signup?plan=growth | 4,000 | 25 |
| Business | http://127.0.0.1:4185/signup?plan=business | 6,500 | 50 |

The trial lasts seven 24-hour days from server-side company creation. At expiry, the company can view and export existing payroll. Imports, changes, new runs, and membership changes require active access. Google identity is keyed by verified issuer and subject. A different, unrelated Google account is not evidence that two accounts represent the same real business.

The sample preview at http://127.0.0.1:4185/sample uses only synthetic, read-only in-memory records. It does not open IndexedDB or use the company database. The company portal is http://127.0.0.1:4185/shared and PixelCraft administration is http://127.0.0.1:4185/platform. Owners can submit a plan request and platform administrators can activate it manually. No payment is collected or initiated.

## Google setup

The running preview has no Google credentials. Continue with Google is disabled there. Authentication was tested with two fixture identities at the provider boundary, and token validation was tested with locally signed tokens. No call was made to a live Google account or project.

To test with an explicitly authorized Google OpenID Connect client, configure SUNETH_GOOGLE_CLIENT_ID, SUNETH_GOOGLE_CLIENT_SECRET, and SUNETH_GOOGLE_CALLBACK in the server process environment. The exact callback for this local preview is http://127.0.0.1:4185/auth/google/callback. Register that exact URI in the authorized client and restrict the Google consent screen to the intended test users. Authenticate with openid and email scopes only. Store the secret in the local secret configuration. Keep it out of chat, source, URLs, and logs. Use HTTPS for any approved non-loopback callback.

Start server.mjs from work/suneth-trial using Node 24 and SUNETH_SHARED_TEST_DB pointed at the dedicated preview database. Leave the Google settings unset for the credential-free preview. Local platform credentials must be provisioned explicitly with the existing shared-setup command. There are no default accounts. Do not connect the live marketing checkout without separately approving deployment and live OAuth testing. [Google OpenID Connect server-flow documentation](https://developers.google.com/identity/openid-connect/openid-connect)

## Verification

- 29 Node tests passed, including exact expiry, duplicate signup, verified-subject return sign-in and email collision, company isolation, all plan caps, server-owned CSV import, expired writes, manual activation with existing rows intact and employee membership scope.
- Isolated Chrome on 4185 passed signup with two fixture identities on desktop and at 390 CSS pixels, Starter import and locked-feature explanation, owner upgrade request, Business access and isolated sample mode.
- This preview does not include live Google sign-in verification, public hosting, marketing checkout edits, or payment processing.
