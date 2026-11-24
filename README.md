# Firma Postman collection

The Postman collection, environment and public workspace kit for the [Firma](https://firma.dev) e-signature API.

- `collection/firma-api.postman_collection.json`: "Firma E-Signature API", Postman Collection v2.1, every operation of the Firma API in 12 folders, starting with a five-step **Getting started** folder with test scripts.
- `environments/firma-production.postman_environment.json`: "Firma (production)", with `baseUrl` and an empty secret `apiKey`.
- `docs/workspace-overview.md`: the public workspace summary and description.
- `docs/publishing-guide.md`: owner steps to publish the workspace on the Postman API Network.
- `assets/firma-icon.png`: the Firma icon for the Postman team logo.

## Use it

1. Import the collection and the environment into Postman.
2. Select **Firma (production)** and paste your workspace API key (Firma dashboard: **Workspace Settings > API**) into `apiKey`. The key goes, as is, into the `Authorization` header.
3. Run the **Getting started** folder: list templates, get a template, create a draft signing request, read it back, delete it. Nothing is sent.
4. Never run the whole collection. Outside Getting started, every request other than GET is skipped unless the variable `allowWrites` is `true`; set it only while you send one request on purpose.

## Rebuild for a new API version

The collection is generated from the Firma OpenAPI document, so a new API version is one command:

```sh
npm install
npm run fetch-spec   # downloads https://app.firma.dev/openapi.json and the docs page list
npm run build        # regenerates collection/, environments/ and spec/build-info.json
npm run validate     # checks the collection against the Postman v2.1.0 JSON schema
npm test             # unit tests
```

How the build works (`scripts/build-collection.mjs`):

- `openapi-to-postmanv2` converts `spec/openapi.json` into a raw collection (URLs, parameters, headers).
- `scripts/folders.mjs` decides the folder, order and name of every operation. An operation that is new in the spec and not listed there lands in a folder called "New in this API version" and the build prints a warning; an operation listed there but removed from the spec fails the build. Add new operations to `folders.mjs` when you see the warning.
- Request bodies, parameter values and saved example responses come from the spec examples, or from a deterministic example built from the schema (`scripts/examples.mjs`). The same spec always produces the same file.
- Each request links its docs.firma.dev API reference page, taken from the docs sitemap snapshot `spec/docs-pages.json` (only pages that exist are linked).
- Every literal email address in a request body (any domain) becomes a `{{recipientEmail}}` variable, and `account_owner_email` is left out of the company update bodies, so no request in the public collection emails an address the user did not choose.
- A collection-level pre-request script skips every request other than GET outside Getting started unless `allowWrites` is `true`. Skipping (`pm.execution.skipRequest()`) needs the Postman app or the Postman CLI, or newman 6.1.0 or later. An older runner has no `pm.execution`, and there the script fails closed: it points every request other than GET (Getting started steps 3 and 5 included) at `https://write-blocked.invalid/`, a reserved name that never resolves, so the request fails before it reaches Firma. The Getting started skips (step 3 while a draft is held, step 5 with no draft) fail closed the same way. Account-wide writes say so in the first line of their description.
- Send requests (create and send, send) carry the retry-safety rules in their descriptions.

`spec/build-info.json` records the spec version and sha256 the collection was built from.

## Live smoke test

```sh
FIRMA_API_KEY=<test-mode key> npm run smoke
```

Runs the Getting started folder with newman against the real API: one draft is created from a template and deleted. The key is read from the environment only. Set `FIRMA_TEMPLATE_ID` to choose the template (default: the newest one in the workspace); it becomes the folder's own `gettingStartedTemplateId`.

## Links

- Documentation: https://docs.firma.dev
- Privacy policy: https://firma.dev/legal/privacy-policy
- Terms and conditions: https://firma.dev/legal/terms-conditions
- Support: support@firma.dev

## License

MIT
