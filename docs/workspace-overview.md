# Firma E-Signature API

**Summary (for the workspace summary field, 140 characters at most):** Legally binding e-signature from your own app with the Firma API: templates, signing requests, webhooks, embedded editors, white labeling.

The text below is the workspace README (paste it in the Markdown editor). Write the support address as `[support@firma.dev](mailto:support@firma.dev)`: Postman turns a bare address into a broken `https://mailto:` link.

---

Firma is an e-signature API for developers. Send contracts, forms and agreements for legally binding electronic signature from your own product: create signing requests from reusable templates or from your own PDF and DOCX files, track every signer, download the signed document with its completion certificate, and get notified through webhooks. Firma also offers embeddable template and signing request editors, custom email domains, organization seals and white labeling.

## Get an API key

1. Sign in to Firma at https://app.firma.dev (or create an account).
2. Open **Workspace Settings > API** and copy the workspace API key.
3. Every request sends the key, as is, in the `Authorization` header. The collection does this for you from the `apiKey` variable.

Firma has two kinds of API key. Each workspace has its own key, which works for that workspace; the key of your company's protected workspace is the **account admin API key**, and only it can run account-wide requests (company settings, domains, email templates, signer terms, company webhooks, new workspaces). Any other workspace key gets `403 PROTECTED_KEY_REQUIRED` there, and each of those requests says so in its description.

## Fork the collection

1. Next to the **Firma E-Signature API** collection, click **View more actions**, then click **Use / Fork**.
2. Choose your workspace. Under **Use as**, make sure **Fork** is selected, then click **Use Collection**.
3. Fork the **Firma (production)** environment the same way, select it, and paste your API key into `apiKey`. Keep the key in your local value; do not share it.

## Your first requests

Open the **Getting started** folder and run its five requests in order (or run the folder with the Collection Runner). It lists your templates, reads one, creates a **draft** signing request, reads it back and deletes it. A draft is never emailed, so nothing is sent.

Never run the whole collection: the other folders act on your live account. Outside Getting started, every request other than GET is skipped unless the variable `allowWrites` is `true`; set it only while you send one request on purpose, then clear it.

From there, **Signing requests > Create and send a signing request** sends a template to a recipient in one call. Read its description first: if that call answers with a 5xx status or a network error, check **List signing requests** before you try again, because the request may already have been sent.

## What is in the collection

| Folder | What it covers |
|---|---|
| Getting started | The five-step walkthrough above, with test scripts |
| Templates | List, read, create and update reusable templates |
| Signing requests | Create, send, track, download, cancel and resend |
| Documents upload | Upload large files before you create a request |
| Webhooks | Register endpoints for signing events, test and rotate secrets |
| Workspaces | Workspaces, their settings, logos and API keys |
| Company | Company profile, settings and logo |
| Email and domains | Custom sending domains and email templates |
| Seals | Organization seals |
| Signer terms | Terms that signers accept before signing |
| Custom fields | Custom data fields |
| Embedding (JWT) | Tokens for the embeddable editors |

## Links

- Documentation: https://docs.firma.dev
- Complete setup guide: https://docs.firma.dev/guides/complete-setup-guide
- Authentication: https://docs.firma.dev/guides/authentication
- Webhooks: https://docs.firma.dev/guides/webhooks
- Rate limits: https://docs.firma.dev/guides/rate-limits
- Website: https://firma.dev
- Privacy policy: https://firma.dev/legal/privacy-policy
- Terms and conditions: https://firma.dev/legal/terms-conditions
- Support: [support@firma.dev](mailto:support@firma.dev)
