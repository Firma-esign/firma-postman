// Folder layout of the curated collection, in the order a developer learns the API.
//
// Every operation in the OpenAPI document must appear here exactly once (key: "METHOD /path").
// The build fails when an operation is listed twice or listed but missing from the spec. An
// operation that exists in the spec but is not listed here goes to the folder
// "New in this API version" and the build prints a warning, so a newer spec still builds.
//
// `name` overrides the request name (the default is the OpenAPI summary).
//
// EXCLUDED_OPERATIONS are spec operations left out of the collection on purpose. The build
// accounts for them (no "New in this API version" warning) and fails when one is no longer in the
// spec or is also listed in a folder.

// The owner held notary signing back from the public collection (2026-12-21): its operations stay
// out until the owner releases them.
export const EXCLUDED_OPERATIONS = [
  'GET /notaries',
  'POST /notaries',
  'GET /notaries/{id}',
  'PATCH /notaries/{id}',
  'POST /notaries/{id}/resend',
  'GET /company/notary-settings',
  'PUT /company/notary-settings',
  'POST /workspaces/{id}/notaries/{notary_id}',
  'DELETE /workspaces/{id}/notaries/{notary_id}',
  'POST /signing-requests/{id}/replace-notary',
];

export const FOLDERS = [
  {
    name: 'Templates',
    description:
      'Templates are reusable documents with recipients (roles) and fields already placed. Most integrations create signing requests from a template.',
    ops: [
      ['GET /templates', 'List templates'],
      ['GET /templates/{id}', 'Get a template'],
      ['GET /templates/{id}/users', 'List template recipients'],
      ['GET /templates/{id}/fields', 'List template fields'],
      ['GET /templates/{id}/reminders', 'List template reminders'],
      ['POST /templates', 'Create a template'],
      ['PATCH /templates/{id}', 'Update a template (partial)'],
      ['PUT /templates/{id}', 'Update a template (full)'],
      ['POST /templates/{id}/duplicate', 'Create a signing request from a template (duplicate)'],
      ['POST /templates/{id}/copy', 'Copy a template to another workspace'],
      ['POST /templates/{id}/replace-document', 'Replace the template document'],
      ['POST /templates/{id}/documents', 'Add a document to a template'],
      ['PUT /templates/{id}/documents/order', 'Reorder template documents'],
      ['PATCH /templates/{id}/documents/{document_id}', 'Replace or rename a template document'],
      ['DELETE /templates/{id}/documents/{document_id}', 'Remove a document from a template'],
      ['DELETE /templates/{id}', 'Delete a template'],
    ],
  },
  {
    name: 'Signing requests',
    description:
      'A signing request is one document (or a set of documents) sent to recipients for signature. Create it as a draft and send it later, or create and send it in one call.',
    ops: [
      ['GET /signing-requests', 'List signing requests'],
      ['GET /signing-requests/{id}', 'Get a signing request'],
      ['GET /signing-requests/status', 'Read the status of many signing requests'],
      ['POST /signing-requests', 'Create a draft signing request'],
      ['POST /signing-requests/create-and-send', 'Create and send a signing request'],
      ['POST /signing-requests/{id}/send', 'Send a draft signing request'],
      ['GET /signing-requests/{id}/users', 'List signing request recipients'],
      ['GET /signing-requests/{id}/fields', 'List signing request fields'],
      ['GET /signing-requests/{id}/reminders', 'List signing request reminders'],
      ['GET /signing-requests/{id}/audit', 'Get the audit trail'],
      ['GET /signing-requests/{id}/download', 'Download the signed document'],
      ['GET /signing-requests/{id}/documents/{document_id}/download', 'Download one document of a signing request'],
      ['PATCH /signing-requests/{id}', 'Update a draft signing request (partial)'],
      ['PUT /signing-requests/{id}', 'Update a draft signing request (full)'],
      ['POST /signing-requests/{id}/documents', 'Add a document to a signing request'],
      ['PUT /signing-requests/{id}/documents/order', 'Reorder signing request documents'],
      ['PATCH /signing-requests/{id}/documents/{document_id}', 'Replace or rename a signing request document'],
      ['DELETE /signing-requests/{id}/documents/{document_id}', 'Remove a document from a signing request'],
      ['DELETE /signing-requests/{id}/seal-participants/{participant_id}', 'Remove a seal participant from a draft'],
      ['POST /signing-requests/{id}/resend', 'Resend to specific recipients'],
      ['POST /signing-requests/{id}/cancel', 'Cancel a signing request'],
      ['DELETE /signing-requests/{id}', 'Delete a draft signing request'],
      ['GET /signing-requests/{id}/signers/{signer_id}/signature', 'Get a signer signature image'],
      ['GET /signing-requests/{id}/signers/{signer_id}/initials', 'Get a signer initials image'],
      ['GET /signing-requests/{id}/signers/{signer_id}/stamps/{field_id}', 'Get a signer stamp image'],
      ['GET /signing-requests/{id}/signers/{signer_id}/files/{field_id}', 'Get a file uploaded by a signer'],
    ],
  },
  {
    name: 'Documents upload',
    description:
      'Upload a large PDF or DOCX in two steps, then create with it. Inline base64 `document` bodies are fine for files up to about 4 MB.\n\n1. **Upload a document** returns a presigned `upload_url` and a `document_id`; its test script saves them in `uploadUrl` and `documentId`.\n2. **Upload the file bytes** PUTs the file to `{{uploadUrl}}`. It uses No Auth on purpose: your API key must never go to the upload URL.\n3. The next create call (**Create a draft signing request**, **Create and send a signing request** or **Create a template**) passes `"document_id": "{{documentId}}"` (or several ids in `document_ids`) instead of `document`.',
    ops: [['POST /documents', 'Upload a document (get an upload URL)']],
  },
  {
    name: 'Webhooks',
    description: [
      'Register HTTPS endpoints that receive signing events.',
      '',
      '- **Turn webhooks on first.** Firma delivers company-level webhooks only when the company switch is on: Firma dashboard, Settings > Webhook Configuration > Enable Webhooks (off by default, not available through the API). The Webhook Signing Secret is on the same page.',
      '- `Test a webhook` bypasses that switch, so a successful test does not prove that real events will be delivered.',
      '- Every delivery carries `X-Firma-Signature: t=<unix seconds>,v1=<hex>`: an HMAC-SHA256 over `<t>.<raw body>` with your signing secret. Accept `X-Firma-Signature-Old` during a secret rotation, compare in constant time, reject timestamps older than 5 minutes, and de-duplicate by the payload `id` (retries reuse it).',
      '- Answer within 5 seconds and do slow work later, or Firma retries and can disable the webhook.',
      '',
      'Guide: https://docs.firma.dev/guides/webhooks',
    ].join('\n'),
    ops: [
      ['GET /webhooks', 'List webhooks'],
      ['POST /webhooks', 'Create a webhook'],
      ['GET /webhooks/{id}', 'Get a webhook'],
      ['PUT /webhooks/{id}', 'Update a webhook'],
      ['POST /webhooks/{id}/test', 'Send a test event'],
      ['DELETE /webhooks/{id}', 'Delete a webhook'],
      ['GET /webhooks/secret-status', 'Get the webhook secret rotation status'],
      ['POST /webhooks/rotate-secret', 'Rotate the webhook signing secret'],
      ['GET /workspaces/{id}/webhooks/secret-status', 'Get the workspace webhook secret status'],
      ['POST /workspaces/{id}/webhooks/rotate-secret', 'Rotate the workspace webhook secret'],
    ],
  },
  {
    name: 'Workspaces',
    description:
      'Workspaces separate teams, brands or end customers inside one Firma company. Each workspace has its own API key, settings, templates and signing requests.',
    ops: [
      ['GET /workspaces', 'List workspaces'],
      ['GET /workspaces/{id}', 'Get a workspace'],
      ['POST /workspaces', 'Create a workspace'],
      ['PATCH /workspaces/{id}', 'Update a workspace (partial)'],
      ['PUT /workspaces/{id}', 'Update a workspace (full)'],
      ['GET /workspace/{workspace_id}/settings', 'Get workspace settings'],
      ['PUT /workspace/{workspace_id}/settings', 'Update workspace settings'],
      ['POST /workspaces/{id}/logo', 'Upload a workspace logo'],
      ['DELETE /workspaces/{id}/logo', 'Remove the workspace logo'],
      ['POST /workspaces/{id}/api-key/regenerate', 'Regenerate the workspace API key'],
      ['POST /workspaces/{id}/api-key/expire', 'Expire pending workspace API keys'],
    ],
  },
  {
    name: 'Company',
    description: 'Company profile, company-wide settings and branding.',
    ops: [
      ['GET /company', 'Get company information'],
      ['PATCH /company', 'Update company information (partial)'],
      ['PUT /company', 'Update company information (full)'],
      ['GET /company/settings', 'Get company settings'],
      ['PUT /company/settings', 'Update company settings'],
      ['POST /company/logo', 'Upload the company logo'],
      ['DELETE /company/logo', 'Remove the company logo'],
    ],
  },
  {
    name: 'Email and domains',
    description:
      'Send signing emails from your own domain and customize email content per company or workspace.',
    ops: [
      ['GET /company/domains', 'List company domains'],
      ['POST /company/domains', 'Add a company domain'],
      ['GET /company/domains/{id}', 'Get a company domain'],
      ['POST /company/domains/{id}/verify-ownership', 'Verify company domain ownership'],
      ['POST /company/domains/{id}/verify-dns', 'Verify company domain DNS records'],
      ['POST /company/domains/{id}/finalize', 'Finalize a company domain'],
      ['POST /company/domains/{id}/set-primary', 'Set the primary company domain'],
      ['DELETE /company/domains/{id}', 'Delete a company domain'],
      ['GET /workspace/{workspace_id}/domains', 'List workspace domains'],
      ['POST /workspace/{workspace_id}/domains', 'Add a workspace domain'],
      ['GET /workspace/{workspace_id}/domains/{id}', 'Get a workspace domain'],
      ['POST /workspace/{workspace_id}/domains/{id}/verify-ownership', 'Verify workspace domain ownership'],
      ['POST /workspace/{workspace_id}/domains/{id}/verify-dns', 'Verify workspace domain DNS records'],
      ['POST /workspace/{workspace_id}/domains/{id}/finalize', 'Finalize a workspace domain'],
      ['POST /workspace/{workspace_id}/domains/{id}/set-primary', 'Set the primary workspace domain'],
      ['DELETE /workspace/{workspace_id}/domains/{id}', 'Delete a workspace domain'],
      ['GET /email-templates/placeholders', 'List email template placeholders'],
      ['GET /email-templates/defaults/{language}', 'Get the default email templates'],
      ['GET /company/email-templates', 'List company email templates'],
      ['PUT /company/email-templates/{email_type}', 'Create or update a company email template'],
      ['DELETE /company/email-templates/{email_type}', 'Delete a company email template'],
      ['GET /workspace/{workspace_id}/email-templates', 'List workspace email templates'],
      ['GET /workspace/{workspace_id}/email-templates/{email_type}', 'Get a workspace email template'],
      ['PUT /workspace/{workspace_id}/email-templates/{email_type}', 'Create or update a workspace email template'],
      ['DELETE /workspace/{workspace_id}/email-templates/{email_type}', 'Delete a workspace email template'],
    ],
  },
  {
    name: 'Seals',
    description:
      'Organization seals let a company or workspace sign as an organization (PAdES electronic seal). Guide: https://docs.firma.dev/guides/organization-seals',
    ops: [
      ['GET /seals', 'List organization seals'],
      ['POST /seals', 'Create an organization seal'],
      ['GET /seals/{id}', 'Get an organization seal'],
      ['PATCH /seals/{id}', 'Update an organization seal'],
      ['GET /seals/{id}/image', 'Get the seal image'],
      ['GET /seals/{id}/applications', 'List seal applications'],
      ['GET /seals/{id}/access-log', 'List the seal access log'],
      ['DELETE /seals/{id}', 'Revoke an organization seal'],
      ['DELETE /seals/{id}/erase', 'Erase a seal lineage'],
    ],
  },
  {
    name: 'Signer terms',
    description: 'Terms that signers accept before signing, per language, for the company or a workspace.',
    ops: [
      ['GET /company/signer-terms', 'List company signer terms'],
      ['PUT /company/signer-terms/{language}', 'Create or update company signer terms'],
      ['DELETE /company/signer-terms/{language}', 'Delete company signer terms'],
      ['GET /workspace/{workspace_id}/signer-terms', 'List workspace signer terms'],
      ['PUT /workspace/{workspace_id}/signer-terms/{language}', 'Create or update workspace signer terms'],
      ['DELETE /workspace/{workspace_id}/signer-terms/{language}', 'Delete workspace signer terms'],
    ],
  },
  {
    name: 'Custom fields',
    description: 'Custom data fields for workspaces, templates and signing requests.',
    ops: [
      ['GET /workspace/{workspace_id}/custom-fields', 'List workspace custom fields'],
      ['POST /workspace/{workspace_id}/custom-fields', 'Create a workspace custom field'],
      ['PUT /workspace/{workspace_id}/custom-fields/{field_id}', 'Update a workspace custom field'],
      ['DELETE /workspace/{workspace_id}/custom-fields/{field_id}', 'Delete a workspace custom field'],
      ['GET /templates/{template_id}/custom-fields', 'List template custom fields'],
      ['POST /templates/{template_id}/custom-fields', 'Create a template custom field'],
      ['DELETE /templates/{template_id}/custom-fields/{field_id}', 'Delete a template custom field'],
      ['GET /signing-requests/{request_id}/custom-fields', 'List signing request custom fields'],
      ['POST /signing-requests/{request_id}/custom-fields', 'Create a signing request custom field'],
      ['DELETE /signing-requests/{request_id}/custom-fields/{field_id}', 'Delete a signing request custom field'],
    ],
  },
  {
    name: 'Embedding (JWT)',
    description:
      'Short-lived tokens for the embeddable template editor and signing request editor. Guides: https://docs.firma.dev/guides/embeddable-template-editor and https://docs.firma.dev/guides/embeddable-signing-request-editor',
    ops: [
      ['POST /generate-template-token', 'Generate a template editor token'],
      ['POST /revoke-template-token', 'Revoke a template editor token'],
      ['POST /jwt/generate-signing-request', 'Generate a signing request editor token'],
      ['POST /jwt/revoke-signing-request', 'Revoke a signing request editor token'],
    ],
  },
];

// Path parameter name (per path prefix) -> collection variable. Unlisted parameters keep the
// spec example value.
export function pathVariableFor(path, param) {
  if (param === 'workspace_id') return 'workspaceId';
  if (param === 'template_id') return 'templateId';
  if (param === 'request_id') return 'signingRequestId';
  if (param === 'document_id') return 'documentId';
  if (param === 'signer_id') return 'signerId';
  if (param === 'participant_id') return 'sealParticipantId';
  if (param === 'field_id') return 'fieldId';
  if (param === 'id') {
    if (path.startsWith('/templates/')) return 'templateId';
    if (path.startsWith('/signing-requests/')) return 'signingRequestId';
    if (path.startsWith('/webhooks/')) return 'webhookId';
    if (path.startsWith('/workspaces/')) return 'workspaceId';
    if (path.startsWith('/seals/')) return 'sealId';
    if (path.includes('/domains/')) return 'domainId';
  }
  return null;
}

// Collection variables (all empty; filled by the Getting started scripts or by you).
export const COLLECTION_VARIABLES = [
  ['templateId', 'Template id used by the Templates and Signing requests folders. Set it yourself (from List templates); Getting started never changes it.'],
  ['signingRequestId', 'Signing request id. Getting started step 3 fills it only when it is empty, and step 5 clears it when it deletes that draft.'],
  ['workspaceId', 'Workspace id (from List workspaces).'],
  ['webhookId', 'Webhook id (from List webhooks or Create a webhook).'],
  ['sealId', 'Organization seal id.'],
  ['domainId', 'Email domain id.'],
  ['documentId', 'Document id inside a template or signing request, or the document_id saved by Upload a document.'],
  ['signerId', 'Recipient (signer) id inside a signing request.'],
  ['sealParticipantId', 'Seal participant id inside a signing request.'],
  ['fieldId', 'Field id or custom field id.'],
];
