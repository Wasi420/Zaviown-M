# Zeviown Cloud Upgrade — setup guide

This version keeps the existing Zeviown screens and adds Supabase authentication, shared cloud inventory, staff management, Realtime refresh, and private cloud storage for product photos.

## Important before you begin

- Use a new Supabase project for this Zeviown workspace.
- The key in `supabase-config.js` must be the **Publishable** key (or legacy `anon` public key). It is meant for browser use.
- NEVER paste a `service_role` key or a Supabase Secret key into `supabase-config.js`, `index.html`, or any public GitHub repository.
- To migrate your current browser's existing products/orders/expenses/stock history, sign in to the new cloud version from the **same browser and same published website address** that currently stores your old Zeviown data. The first owner sign-in imports that local data if the cloud workspace is still empty. Existing local photos are copied to Supabase Storage during sign-in. Old local staff logins are not migrated; recreate staff accounts from the Owner's Staff page because Supabase must issue each person a new Auth account.
- Do not delete the old website or clear browser data until you have checked the new cloud version and downloaded a backup.

## Part 1 — Create your Supabase project

1. Open https://supabase.com/dashboard and create a new project.
2. Choose a project name (for example, `zeviown-inventory`), a strong database password, and a region close to Bangladesh if available.
3. Wait for the project to finish provisioning.

## Part 2 — Create the database and security rules

1. Open your project and choose **SQL Editor**.
2. Create a new query.
3. Open `supabase/schema.sql` from this project, copy the entire file, and paste it into the SQL Editor.
4. Run the query. It creates the profiles/workspace tables, role restrictions, version-checked save function, private photo bucket, and access policies.

If Supabase reports an error, stop and resolve that error before continuing. Do not skip a failed security-policy statement.

## Part 3 — Create the first Owner login

1. In Supabase, open **Authentication → Users**.
2. Choose **Add user**.
3. Enter this exact email address: `owner@users.zeviown.app`.
4. Choose a strong password. This is the Owner's first password; it does not need to be `owner123`.
5. Mark the email as confirmed/verified when the Dashboard offers that option, then create the user.
6. Open the new user and copy its **UID**.
7. Return to **SQL Editor**, run this query after replacing both UUID placeholders with that same UID:

```sql
insert into public.profiles (id, name, username, role, owner_id)
values (
  'PASTE_OWNER_UID_HERE',
  'Owner',
  'owner',
  'owner',
  'PASTE_OWNER_UID_HERE'
);
```

Do not run the insert twice. If you already created the Owner profile, skip this step.

## Part 4 — Deploy the protected staff-management function

The browser must never receive the Supabase service-role/secret key. This Edge Function uses the server-side secret to create and remove Auth users safely.

1. In your project, open **Edge Functions** and create a function named exactly `manage-user`.
2. Open `supabase/functions/manage-user/index.ts` from this project, copy the entire file into the function editor, and deploy it.
3. Keep JWT verification enabled for this function.
4. In **Edge Functions → Secrets** (or the project function secrets area), ensure these server-side values exist:
   - `SUPABASE_URL` — your project URL
   - `SUPABASE_ANON_KEY` or `SUPABASE_PUBLISHABLE_KEY` — public project key
   - `SUPABASE_SERVICE_ROLE_KEY` or `SUPABASE_SECRET_KEY` — secret server key

Supabase normally supplies project URL and API keys to Edge Functions automatically. Add the relevant secret if your project does not expose it automatically. The service-role/secret value must be stored only in Edge Function secrets, never in the website files.

## Part 5 — Connect the website to Supabase

1. In Supabase, open **Project Settings → API Keys** (the label may appear as **API** in some Dashboard layouts).
2. Copy the **Project URL**.
3. Copy the **Publishable key**. If your project only shows the older key format, use the `anon` public key.
4. Open `supabase-config.js` in this project and replace the two placeholder values:

```js
window.ZEVIOWN_SUPABASE = {
  url: 'YOUR_PROJECT_URL',
  anonKey: 'YOUR_PUBLISHABLE_OR_ANON_KEY'
};
```

Do not put the service-role/secret key here.

## Part 6 — Publish on GitHub Pages

Upload these website files to the same GitHub Pages repository/folder as your current site:

- `index.html`
- `bulk-import.js`
- `manifest.json`
- `supabase-config.js`

The `supabase/` folder contains your SQL and Edge Function source files for reference; the deployed Edge Function runs from Supabase, not from GitHub Pages. It is fine to keep that folder in your repository too.

Commit the changes and open your published GitHub Pages address. Sign in with:

- Username: `owner`
- Password: the password you created for the Auth user in Part 3

On the first Owner sign-in, the app creates the cloud workspace. If you are signing in from the same browser/origin that has your old Zeviown data, it copies the old inventory records into the cloud workspace automatically.

## Part 7 — Test a staff login on another device

1. Sign in as Owner.
2. Open **Staff** and create a member using a username and password (password minimum: 8 characters).
3. Open the published website on a different PC/phone or a private browser session.
4. Sign in using exactly that staff username and password.
5. Check that both devices see the same products. Make a test sale from the staff device and check that the Owner device receives the updated inventory/order.
6. Test owner-only controls: staff should not see Expenses, Bulk Import, or Staff; staff should not be able to change product details or add stock through the database save API.

## Notes and known limitations

- Staff credentials are username/password accounts backed by Supabase Auth. The app creates an internal sign-in email behind the scenes; staff do not need an email address.
- Password reset emails are not configured because these internal accounts do not use real email addresses. The Owner can remove and recreate a staff login. The Owner can change their own username/password from **Staff → Owner account settings** while signed in.
- Inventory is saved as a shared JSON workspace document. Realtime updates refresh other open devices. The version check blocks stale writes; when two devices save at the same time, the later stale device is asked to reload rather than silently overwrite the latest server data. Enter any unsynced change again after reloading.
- Staff can create sales and reduce stock, but database rules prevent them from changing product details, expenses, import history, or owner account profiles through the normal save function.
- Keep using **Download backup** regularly. Test the cloud connection and backup before removing the old deployment.
