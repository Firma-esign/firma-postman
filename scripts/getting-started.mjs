// The Getting started folder (five steps with test scripts) and the collection-level write guard.

import { stableId, jsonBody, testEvent, prerequestEvent } from './helpers.mjs';
import { POLLING_GUIDANCE } from './descriptions.mjs';

// Point the `id` path variable of a request (and of its saved examples) at another variable.
function useIdVariable(it, variable) {
  const swap = (vars) => (vars || []).map((v) => (v.key === 'id' ? { ...v, value: `{{${variable}}}` } : v));
  it.request.url.variable = swap(it.request.url.variable);
  for (const r of it.response) if (r.originalRequest) r.originalRequest.url.variable = swap(r.originalRequest.url.variable);
}
const useDraftId = (it) => useIdVariable(it, 'draftSigningRequestId');

// Skip the current request, failing closed. pm.execution.skipRequest() exists from newman 6.1.0
// (postman-sandbox 4.3.0); an older runner has no pm.execution, and a script error there does not
// stop the request (postman-runtime sends it anyway unless the run bails). So when the runner cannot
// skip, the request is pointed at a reserved .invalid host (RFC 6761: never resolves) and fails
// without reaching Firma. url is a request property a pre-request script may change in every
// postman-runtime version (auth is not in 7.29, the runtime of newman 5.3.2), so the URL is what
// we change.
const BLOCKED_URL = 'https://write-blocked.invalid/';
function skipRequestLines(indent) {
  return [
    "if (pm.execution && typeof pm.execution.skipRequest === 'function') {",
    '  pm.execution.skipRequest();',
    '} else {',
    `  console.log('This runner cannot skip requests (that needs newman 6.1.0 or later, the Postman CLI or a current Postman app), so "' + pm.info.requestName + '" goes to ${BLOCKED_URL} instead: a reserved name that never resolves, so the request fails and never reaches Firma.');`,
    `  pm.request.url.update('${BLOCKED_URL}');`,
    '}',
  ].map((l) => indent + l);
}

// Collection-level pre-request guard. A run of the whole collection (Collection Runner,
// newman, a monitor) must not change the account or send: every request other than GET
// outside the Getting started folder is skipped unless the variable allowWrites is "true".
// A runner without pm.execution cannot tell where a request lives, so there every request
// other than GET (Getting started included) is blocked unless allowWrites is "true".
export const WRITE_GUARD = [
  '// Write guard: requests other than GET outside the Getting started folder run only when the',
  '// variable allowWrites is "true". Never run the whole collection with allowWrites on.',
  "var firmaLocation = (pm.execution && pm.execution.location) || [];",
  "if (pm.request.method !== 'GET' && firmaLocation.indexOf('Getting started') === -1 && pm.variables.get('allowWrites') !== 'true') {",
  "  console.log('Skipped \"' + pm.info.requestName + '\": it can change your Firma account or send email. Requests other than GET outside Getting started run only when the variable allowWrites is \"true\". To send this one request, set allowWrites to true in your environment, send it, then clear allowWrites again.');",
  ...skipRequestLines('  '),
  '}',
];

export function gettingStartedFolder(byKey) {
  const pick = (key, name, mutate) => {
    const base = structuredClone(byKey.get(key));
    base.id = stableId('getting-started', key);
    base.name = name;
    for (const r of base.response) r.id = stableId('getting-started-response', key, r.id);
    mutate(base);
    return base;
  };

  const listTemplates = pick('GET /templates', '1. List templates', (it) => {
    it.request.description =
      'Lists the templates in the workspace of your API key, newest first. The test script saves the first template id in the collection variable `gettingStartedTemplateId`, which only this folder uses (to walk through another template, set `gettingStartedTemplateId` in your environment). The shared `templateId` used by the Templates folder is never set for you.\n\n' +
      it.request.description;
    it.event = [
      testEvent([
        "pm.test('Status is 200', () => pm.response.to.have.status(200));",
        'const body = pm.response.json();',
        "pm.test('Response has a results array', () => pm.expect(body.results).to.be.an('array'));",
        "pm.test('The workspace has at least one template (create one in the Firma dashboard first)', () => pm.expect(body.results.length).to.be.above(0));",
        "if (pm.environment.get('gettingStartedTemplateId')) {",
        "  console.log('Using gettingStartedTemplateId from the environment');",
        '} else if (body.results && body.results.length > 0) {',
        "  pm.collectionVariables.set('gettingStartedTemplateId', body.results[0].id);",
        '}',
      ]),
    ];
  });

  const getTemplate = pick('GET /templates/{id}', '2. Get a template', (it) => {
    useIdVariable(it, 'gettingStartedTemplateId');
    it.request.description =
      'Reads the template saved in step 1, including its recipients (roles) and fields.\n\n' + it.request.description;
    it.event = [
      testEvent([
        "pm.test('Status is 200', () => pm.response.to.have.status(200));",
        'const body = pm.response.json();',
        "pm.test('Returns the requested template', () => pm.expect(body.id).to.eql(pm.variables.get('gettingStartedTemplateId')));",
      ]),
    ];
  });

  const createDraft = pick('POST /signing-requests', '3. Create a draft signing request', (it) => {
    const body = { template_id: '{{gettingStartedTemplateId}}', name: 'Postman getting started draft' };
    it.request.body = jsonBody(body);
    for (const r of it.response) if (r.originalRequest) r.originalRequest.body = jsonBody(body);
    it.request.description =
      'Creates a **draft** signing request from the template. A draft is not sent: no email goes out. Step 5 deletes it. The test script saves its id in `draftSigningRequestId` (and in `signingRequestId` when that is empty). While a draft from an earlier run is still held in `draftSigningRequestId`, this request is skipped: run step 5 first, so no draft is left behind.\n\n' +
      it.request.description;
    it.event = [
      prerequestEvent([
        "const held = pm.collectionVariables.get('draftSigningRequestId');",
        'if (held) {',
        "  console.log('Draft ' + held + ' from an earlier step 3 is still held in draftSigningRequestId. Run step 5 first to delete it (or clear the variable if you deleted it yourself). Skipping step 3 so that no second draft is created.');",
        ...skipRequestLines('  '),
        '}',
      ]),
      testEvent([
        "pm.test('Status is 201', () => pm.response.to.have.status(201));",
        'const body = pm.response.json();',
        "pm.test('The signing request is a draft', () => pm.expect(body.status).to.eql('draft'));",
        "pm.test('Returns an id', () => pm.expect(body.id).to.be.a('string').and.not.empty);",
        'if (body && body.id) {',
        "  pm.collectionVariables.set('draftSigningRequestId', body.id);",
        "  if (!pm.collectionVariables.get('signingRequestId')) pm.collectionVariables.set('signingRequestId', body.id);",
        '}',
      ]),
    ];
  });

  const readBack = pick('GET /signing-requests/{id}', '4. Read the draft back', (it) => {
    useDraftId(it);
    it.request.description =
      'Reads the draft created in step 3. `status.sent` is `false` until the request is sent.\n\n' +
      it.request.description;
    it.event = [
      testEvent([
        "pm.test('Status is 200', () => pm.response.to.have.status(200));",
        'const body = pm.response.json();',
        "pm.test('Returns the draft from step 3', () => pm.expect(body.id).to.eql(pm.collectionVariables.get('draftSigningRequestId')));",
        "pm.test('The draft has not been sent', () => pm.expect(body.status.sent).to.eql(false));",
      ]),
    ];
  });

  const deleteDraft = pick('DELETE /signing-requests/{id}', '5. Delete the draft', (it) => {
    useDraftId(it);
    it.request.description =
      'Deletes the draft created in step 3 (only unsent drafts can be deleted; a sent request answers 409 `ALREADY_SENT`, use cancel instead). The request is skipped when step 3 did not create a draft in this collection. Only a 200 answer clears `draftSigningRequestId` (and `signingRequestId` when it names the same draft); after any other answer the id stays, and the console says which draft is still there.\n\n' +
      it.request.description;
    it.event = [
      prerequestEvent([
        "if (!pm.collectionVariables.get('draftSigningRequestId')) {",
        "  console.log('No draft from step 3: skipping the delete');",
        ...skipRequestLines('  '),
        '}',
      ]),
      testEvent([
        "const draftId = pm.collectionVariables.get('draftSigningRequestId');",
        "pm.test('Status is 200', () => pm.response.to.have.status(200));",
        'if (pm.response.code === 200) {',
        '  let body = {};',
        '  try { body = pm.response.json(); } catch (e) { body = {}; }',
        "  pm.test('Deleted the draft from step 3', () => pm.expect(body.signing_request_id).to.eql(draftId));",
        "  pm.collectionVariables.unset('draftSigningRequestId');",
        "  if (pm.collectionVariables.get('signingRequestId') === draftId) pm.collectionVariables.unset('signingRequestId');",
        '} else {',
        "  console.log('The delete answered ' + pm.response.code + ': draft ' + draftId + ' is still kept in draftSigningRequestId. Send step 5 again, or delete the draft in the Firma dashboard and clear the variable.');",
        '}',
      ]),
    ];
  });

  return {
    id: stableId('folder', 'Getting started'),
    name: 'Getting started',
    description: [
      'Five requests that walk the basic flow. Run them in order (or run the folder with the Collection Runner):',
      '',
      '1. List templates (saves a template id)',
      '2. Get a template',
      '3. Create a draft signing request (a draft sends no email)',
      '4. Read the draft back',
      '5. Delete the draft',
      '',
      'Before you start: select the **Firma (production)** environment and paste your API key into `apiKey` (Firma dashboard: Workspace Settings > API). The workspace needs at least one template.',
      '',
      'This folder uses its own variable `gettingStartedTemplateId`; it never sets the shared `templateId`, so the Templates folder never acts on a template you did not choose. Steps 3 and 5 are the only writes that run without `allowWrites`.',
      '',
      POLLING_GUIDANCE,
      '',
      'Guide: https://docs.firma.dev/guides/complete-setup-guide',
    ].join('\n'),
    item: [listTemplates, getTemplate, createDraft, readBack, deleteDraft],
  };
}
