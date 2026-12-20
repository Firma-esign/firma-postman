// Text of the collection: descriptions, request notes, sample-body overrides, and the rules that
// decide which requests carry the account-wide and account admin key notes.

export const BASE_URL = 'https://api.firma.dev/functions/v1/signing-request-api';

// Writes that change the live account for every later request: company and workspace
// profile, settings, branding, domains, email templates, signer terms, custom fields, API
// keys, webhook registrations and secrets, and organization seals.
export function isAccountWideWrite(key) {
  const [method, p] = key.split(' ');
  if (method === 'GET') return false;
  return (
    /^\/company(\/|$)/.test(p) ||
    /^\/workspaces?(\/|$)/.test(p) ||
    /^\/webhooks(\/rotate-secret|\/\{id\})?$/.test(p) ||
    /^\/seals(\/|$)/.test(p)
  );
}

export const ACCOUNT_WIDE_LINE =
  '**This request changes your live Firma account** (settings that every later signing request, email or webhook uses). Send it only on purpose: like every write outside Getting started, it runs only when the variable `allowWrites` is `true`.';

// ---------------------------------------------------------------------------------------------
// Account admin API key (API 1.45.1): account-wide operations refuse any other workspace key.

export const KEY_KINDS =
  'Firma has two kinds of API key. Each workspace has its own key, which works for that workspace (its templates, signing requests and webhooks); the key of your company\'s protected workspace is the **account admin API key**, and only it can run account-wide requests such as company settings, domains, email templates, signer terms, company webhooks and new workspaces. Any other workspace key gets `403 PROTECTED_KEY_REQUIRED` there, and each of those requests says so in its description.';

const ADMIN_KEY_ALWAYS = new Set([
  'POST /workspaces',
  'PUT /company', 'PATCH /company', 'POST /company/logo', 'DELETE /company/logo', 'GET /company/settings', 'PUT /company/settings',
  'GET /company/email-templates', 'PUT /company/email-templates/{email_type}', 'DELETE /company/email-templates/{email_type}',
  'GET /company/signer-terms', 'PUT /company/signer-terms/{language}', 'DELETE /company/signer-terms/{language}',
  'POST /webhooks/rotate-secret', 'GET /webhooks/secret-status',
  'POST /templates/{id}/copy',
]);
const ADMIN_KEY_COMPANY_WEBHOOK = new Set([
  'GET /webhooks', 'POST /webhooks', 'GET /webhooks/{id}', 'PUT /webhooks/{id}', 'DELETE /webhooks/{id}', 'POST /webhooks/{id}/test',
]);

const ADMIN_KEY_LINE =
  'This request needs the account admin API key (the API key of your company\'s protected workspace). With the key of any other workspace it answers `403 PROTECTED_KEY_REQUIRED`.';
const ADMIN_KEY_WEBHOOK_LINE =
  'For a company webhook (one without `workspace_id`), this request needs the account admin API key (the API key of your company\'s protected workspace); any other workspace key gets `403 PROTECTED_KEY_REQUIRED`. A workspace key keeps full access to webhooks created with `workspace_id` set to its own workspace.';
const ADMIN_KEY_SEAL_SWAP_LINE =
  'A seal swap (`swap_to_seal_id` on a paused seal participant of a sent request) needs the account admin API key (the API key of your company\'s protected workspace); any other workspace key gets `403 PROTECTED_KEY_REQUIRED`. Every other change in this request works with the workspace key.';
const WORKSPACE_LIST_LINE =
  'With the account admin API key this lists every workspace of the company; with any other workspace key it lists only that key\'s own workspace.';
const COMPANY_READ_LINE =
  'Every API key of the account can read this. With the account admin API key it returns the whole company; with any other workspace key it returns only `id`, `name` and `language`.';

// The key-scope note of one operation ("METHOD /path"), or null.
export function adminKeyNote(key) {
  if (ADMIN_KEY_ALWAYS.has(key) || /^[A-Z]+ \/company\/domains(\/|$)/.test(key)) return ADMIN_KEY_LINE;
  if (ADMIN_KEY_COMPANY_WEBHOOK.has(key)) return ADMIN_KEY_WEBHOOK_LINE;
  if (key === 'PATCH /signing-requests/{id}') return ADMIN_KEY_SEAL_SWAP_LINE;
  if (key === 'GET /company') return COMPANY_READ_LINE;
  if (key === 'GET /workspaces') return WORKSPACE_LIST_LINE;
  return null;
}

// ---------------------------------------------------------------------------------------------
// Polling guidance (API 1.46.0).

export const POLLING_GUIDANCE =
  'To follow many signing requests, use webhooks or `GET /signing-requests/status` (up to 100 ids in one call, 60 calls per minute per API key) instead of reading each request again and again. A request that settled before the current UTC day can be read 20 times per UTC day per API key on `GET /signing-requests/{id}`, and separately 20 times on `GET /signing-requests/{id}/users`; after that the API answers `429 READ_LIMIT_EXCEEDED`. Do not retry that answer: the request will not change.';

// ---------------------------------------------------------------------------------------------
// ---------------------------------------------------------------------------------------------
// Request-specific text and bodies

const UNCERTAIN_SEND_RULES = [
  '**Send once. Read this before you retry.**',
  '',
  '- If this request answers with a 5xx status (500, 502, 504 or any other), times out, or fails with a network error, the signing request may have been created and sent anyway. Do not send it again. Run **List signing requests** (or check the Firma dashboard) first and look for it.',
  '- Only a 4xx answer (except the 409 codes below), a 429, or a 503 with code `ANCHOR_DISABLED_EDGE` or `SEALS_DISABLED` proves that nothing was created.',
  '- A 409 with code `ALREADY_SENT`, `SEND_EFFECTS_EXIST` or `SEND_IN_PROGRESS` can include `signing_request_id`: read that signing request instead of sending a new one.',
  '- If you automate this call (collection runner, monitors, scripts, or a workflow engine that retries failed steps), make sure a retry can never send it a second time: record that the send is about to happen before the call, and refuse a second send for the same record.',
].join('\n');

export const OVERRIDES = {
  'POST /signing-requests': {
    body: {
      template_id: '{{templateId}}',
      name: 'Service agreement',
    },
    note: [
      'Creates a **draft**: nothing is emailed until you call **Send a draft signing request**. Provide exactly one document source: `template_id`, `document` (base64 PDF or DOCX), `document_id` (from **Upload a document**) or `document_ids`. With `template_id`, the template recipients and fields are copied; add `recipients` (matched by `template_user_id`) to fill in names and emails.',
    ].join('\n'),
  },
  'POST /signing-requests/create-and-send': {
    body: {
      template_id: '{{templateId}}',
      name: 'Service agreement',
      recipients: [
        {
          template_user_id: '{{templateUserId}}',
          first_name: 'Jane',
          last_name: 'Doe',
          email: '{{recipientEmail}}',
          designation: 'Signer',
          order: 1,
        },
      ],
    },
    note: [
      UNCERTAIN_SEND_RULES,
      '',
      '**Recipients.** Every template recipient (role) needs a recipient in this body: match each one by `template_user_id` (from **List template recipients**); it keeps that role\'s designation and order. Set the collection variables `templateUserId` and `recipientEmail` before you send. `settings.send_signing_email: false` in the response means no invitation email was sent.',
    ].join('\n'),
  },
  'POST /signing-requests/{id}/send': { note: UNCERTAIN_SEND_RULES },
  'POST /signing-requests/{id}/resend': {
    note: 'Resends the invitation to the recipients listed in `recipient_ids` (required). As with sending, do not repeat this request after a 5xx, a timeout or a network error without checking the signing request first.',
  },
  'GET /signing-requests/{id}/download': {
    note: 'Returns JSON with a short-lived `download_url`, not the PDF itself. A 409 with `no_document_available` (in `error`) means the request was not sent yet (send it first), or, for a finished request, that the signed document and its completion certificate are still being produced: retry shortly. A 503 means a document is being generated: retry after the `Retry-After` interval.',
  },
  'GET /signing-requests': {
    note: 'Paginated (up to 200 per page with `page_size`). Read every page before you act on "not found". `sort_by` accepts `created_on`, not `created_at`.',
  },
  'GET /signing-requests/status': {
    query: { ids: '{{signingRequestId}}' },
  },
};

// ---------------------------------------------------------------------------------------------
// Collection and environment descriptions

export const COLLECTION_DESCRIPTION = (version) =>
  [
    'Firma is an e-signature API: send documents for legally binding electronic signature from your own product, with templates, embedded editors and signing, webhooks, custom email domains and white labeling.',
    '',
    '## Authentication',
    '',
    'Every request sends your workspace API key, as is, in the `Authorization` header. The collection does this for you from the `apiKey` variable.',
    '',
    '1. In the Firma dashboard, open **Workspace Settings > API** and copy the API key.',
    '2. Select the **Firma (production)** environment and paste the key into `apiKey` (a secret variable).',
    '',
    KEY_KINDS,
    '',
    '## Start here',
    '',
    'Run the **Getting started** folder: it lists templates, reads one, creates a draft signing request, reads it back and deletes it. Nothing is sent.',
    '',
    '## Never run the whole collection',
    '',
    'Run single requests, or the Getting started folder. The other folders act on your live account: they create, change and delete templates, webhooks, settings and email templates, and they send signing requests. To protect you, a collection-level script skips every request other than GET outside Getting started unless the variable `allowWrites` is `true`; the console names each skipped request. Set `allowWrites` to `true` only while you send the one request you mean to send, then clear it again.',
    '',
    'Skipping needs the Postman app or the Postman CLI, or newman 6.1.0 or later. An older runner cannot skip: there the script sends each request other than GET (Getting started included) to `https://write-blocked.invalid/` instead, a reserved name that never resolves, so the request fails and never reaches Firma. Update the runner rather than relying on that.',
    '',
    '## Following many signing requests',
    '',
    POLLING_GUIDANCE,
    '',
    '## Good to know',
    '',
    '- Base URL: `{{baseUrl}}` = ' + BASE_URL,
    '- Rate limits are listed on each endpoint and in the guide: https://docs.firma.dev/guides/rate-limits',
    '- Errors answer with a JSON body that carries an `error` message and, for most errors, a machine-readable `code`.',
    '- Webhooks need the Enable Webhooks switch in the dashboard (see the Webhooks folder).',
    '',
    '## Links',
    '',
    '- Documentation: https://docs.firma.dev',
    '- Authentication guide: https://docs.firma.dev/guides/authentication',
    '- Privacy policy: https://firma.dev/legal/privacy-policy',
    '- Terms and conditions: https://firma.dev/legal/terms-conditions',
    '- Support: support@firma.dev',
    '',
    `Generated from the Firma OpenAPI document version ${version}.`,
  ].join('\n');

export const ENVIRONMENT_DESCRIPTION = [
  'Firma production API. Paste your API key into `apiKey` (a secret variable); it goes, as is, into the `Authorization` header.',
  '',
  KEY_KINDS,
].join('\n');
