# Publishing the Firma workspace on the Postman API Network

Owner steps, in order. Nothing here has been done yet: no Postman account, team or workspace exists for Firma. The UI wording in **bold** is quoted from Postman's documentation (Postman Docs v12, read on 2026-11-24); each step cites its source page. Postman changes its UI often, so if a label differs, follow the cited page.

Files you will import (from this repository):

- `collection/firma-api.postman_collection.json` (the collection "Firma E-Signature API")
- `environments/firma-production.postman_environment.json` (the environment "Firma (production)")
- `docs/workspace-overview.md` (summary and description text)
- `assets/firma-icon.png` (team logo; 512 x 512 px with transparent padding, from the Firma brand kit)

Rebuild the files first if the API changed: `npm run fetch-spec && npm run build && npm run validate && npm test`.

## 1. Create the Postman team

Sign in to Postman with the Firma account that should own the public presence (a shared company login is easier to hand over than a personal one).

1. From the Postman header, click your profile picture, then hover over your name and email address and click **Account settings**.
2. In the left sidebar, click **Teams**.
3. Click **Create Team**.
4. Change the team name to `Firma` and change the team URL to match (for example `firma-dev`; the handles `firma` and `firma-dev` showed "Profile cannot be found" on 2026-11-24, so they looked free, but Postman decides when you save).
5. Leave the team discoverable (on by default).
6. Upload `assets/firma-icon.png` as the team logo.
7. Click **Save**.

Source: https://learning.postman.com/docs/administration/managing-your-team/create-teams

Note: a different, empty, unverified team named "Firma" (handle `firma3-4861`, 0 workspaces, 0 collections) already exists on the network. It is not ours as far as we know; pick a URL that does not collide.

## 2. Make the team profile public

1. Click your profile in the header, then select the name of your organization or team.
2. Click **Team profile**.
3. Select **Make my team's profile public**.

Fill in the profile with the website (https://firma.dev), a short description (the summary in `docs/workspace-overview.md`) and the logo.

Source: https://learning.postman.com/docs/collaborating-in-postman/using-workspaces/public-workspaces (section "Make your team profile public")

## 3. Create the workspace (internal first)

Postman recommends creating the workspace as internal, curating it, and making it public at the end.

1. From the Postman header, click **Workspaces > Create Workspace**.
2. Click **Next**, name it `Firma E-Signature API`.
3. Click **Internal**, then **Only you and invited people**.
4. Click **Create**.
5. On the workspace **Overview** tab: under **Workspace description**, paste the body of `docs/workspace-overview.md` (everything below the line); under **About**, add the summary from the top of that file.

Sources: https://learning.postman.com/v11/docs/postman-api-network/showcase/prepare/public-workspace (sections "Create your public workspace" and "Edit your workspace details") and https://learning.postman.com/docs/postman-api-network/showcase/prepare/public-collections

## 4. Import the collection and the environment

1. In the workspace, click **Use resources or import**, then select **Import**.
2. Drag `collection/firma-api.postman_collection.json` and `environments/firma-production.postman_environment.json` into the import window.
3. An **Import Complete** message displays. Check that the collection appears in the left sidebar.

Source: https://learning.postman.com/docs/getting-started/importing-and-exporting/importing-data (section "Import Postman-native data")

Do not import `spec/openapi.json` as a new collection: the curated collection is already built from it.

## 5. Check for secrets, then test it like a new user

1. Open the environment and confirm `apiKey` is empty. To try the collection, paste a **test-mode** key into the local value only. In Postman v12 a variable value is local by default and only a **shared value** syncs to the Postman Cloud; never create a shared value for `apiKey`, and clear your local value when you are done. Source: https://learning.postman.com/docs/use/send-requests/variables/share-variables
2. Run the **Getting started** folder. All five requests should pass their tests, and step 5 deletes the draft created in step 3.
3. Postman's Secret Scanner scans the workspace when it is made public and replaces detected keys with placeholders. Source: https://learning.postman.com/docs/postman-api-network/showcase/publish/overview

## 6. Make the workspace public (this is the publish step)

1. Open the workspace.
2. In the sidebar, select **Workspace overview**.
3. Click the **Settings** tab.
4. Under **Workspace type**, click **Change**.
5. Select **Public**.
6. If you are not a Team Admin, enter a note for the Community Manager.
7. Click **Save changes** (or **Submit request** when approval is needed).

Once the workspace is public, it and its collections are available on the Postman API Network. Postman sends in-app and email notifications to all workspace members.

Source: https://learning.postman.com/docs/collaborating-in-postman/using-workspaces/public-workspaces (section "Convert an existing workspace to a public workspace")

After that, on the workspace **Docs** tab, in **Featured collections**, feature "Firma E-Signature API" and choose the "Firma (production)" environment for it (same page, section "Feature collections in public workspaces").

## 7. Apply for the Verified badge (includes domain verification)

A team needs at least one public workspace before it can apply.

1. In the Postman header, open the navigation menu. Then, click **Public API Network**.
2. In the left sidebar, click **Settings**.
3. Click **Postman verification**. Postman opens the team's verification checklist.
4. Click **Identity**. For each item, click **Review** or **Complete** and follow the onscreen instructions. Identity is verified by proving you own the domain (firma.dev).
5. When every section is complete, click **Submit for review**.

Once Postman approves the application, the team earns the verification badge and access to Publisher Analytics.

Source: https://learning.postman.com/docs/postman-api-network/showcase/prepare/verify-publisher-team

Domain proof is a DNS TXT record on firma.dev. Postman's organization-level domain verification (under **Settings > Organization settings > Domain Management**, **Add Domain**, copy the TXT Record, then **I have added the TXT record to the DNS tool** and **Verify Domain**; up to 24 hours) is documented for Team and Enterprise plans and needs Postman support to enable it. Whether the verification checklist reuses that flow on a free team is not stated in the docs: follow the checklist's onscreen instructions. Keep the TXT record in DNS after verification. Source: https://learning.postman.com/docs/administration/domain-verification-and-capture/add-and-verify-a-domain

## 8. Category (e-signature) on the API Network

The API Network's **Browse APIs** page lists public collections that can be filtered by category (https://learning.postman.com/docs/postman-api-network/explore/find/browse). Postman's documentation does not describe how a publisher chooses or requests a category, and no form for it appears in the docs. Ask Postman after the workspace is public: through the verification application if it offers a category field, otherwise through Postman support, asking for the collection to be listed under an e-signature or document category. This step is unverified.

## 9. After publishing

- Add a **Run in Postman** button to docs.firma.dev (https://learning.postman.com/docs/publishing-your-api/run-in-postman/creating-run-button).
- When the API version changes: `npm run fetch-spec && npm run build && npm run validate && npm test`, then re-import the collection (or keep an internal workspace with a fork and merge a pull request into the public one, as Postman suggests in https://learning.postman.com/docs/postman-api-network/showcase/prepare/team-workspace).
- Post an update on the workspace **Updates** tab for notable API changes.
