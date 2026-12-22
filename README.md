# USA Anime Club

An anime-first chat site with two spaces: Global Chat and user-created Group Chats. Groups can be public or private, and members can join or invite people with a link or room ID.

## Local preview

The interface runs in Preview mode without a backend. Preview data stays in this browser and does not sync between people.

```powershell
node serve.mjs
```

Open <http://127.0.0.1:4173>.

## Stack

- Static HTML, CSS, and JavaScript; no build step.
- Supabase Auth for anonymous guest sessions and unique display names.
- Supabase Postgres with Row Level Security for rooms, memberships, invites, messages, and reactions.
- Supabase Realtime Postgres Changes for messages and Presence for online counts.
- Private Supabase Storage for message images and GIF files.
- Supabase Cron for message expiry; a scheduled Edge Function removes expired media files.

Postgres Changes is a straightforward MVP transport and applies the database read rules to live events as it does to history. Supabase recommends Broadcast for rooms expecting around 3,000 or more concurrent subscribers on a single table feed, because Postgres Changes checks access for each subscriber. The app keeps message text and reaction counts in `public.messages`, so the same 12-hour expiration controls history and live events.

## Connect Supabase

1. Create a Supabase project and enable anonymous sign-ins under **Authentication → Sign In / Providers**.
2. Run [`supabase/migrations/202612220001_chat_foundation.sql`](supabase/migrations/202612220001_chat_foundation.sql) in the SQL Editor. It sets up rooms, access policies, private media storage, Realtime, and the message expiry job.
3. If the migration cannot enable `pg_cron`, enable Cron under **Database → Integrations**, then run the migration's final `cron.unschedule` and `cron.schedule` statements again. Expired message rows become unreadable at 12 hours and are physically removed within one minute.
4. Deploy the media cleanup function:

   ```powershell
   supabase functions deploy purge-expired-media --project-ref YOUR_PROJECT_REF
   ```

5. Store two secrets in Supabase Vault named `usaa_project_url` and `usaa_service_role_key`. Use the project URL and the project's service role key. Keep the service role key in Vault only; never put it in `config.js`, browser code, or a public repository file.
6. Enable `pg_net` if needed, then schedule the cleanup function from the SQL Editor:

   ```sql
   create extension if not exists pg_net with schema extensions;

   select cron.unschedule(jobid)
   from cron.job
   where jobname = 'usaa-purge-expired-chat-media';

   select cron.schedule(
     'usaa-purge-expired-chat-media',
     '* * * * *',
     $$
       select net.http_post(
         url := (select decrypted_secret from vault.decrypted_secrets where name = 'usaa_project_url') || '/functions/v1/purge-expired-media',
         headers := jsonb_build_object(
           'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'usaa_service_role_key'),
           'Content-Type', 'application/json'
         ),
         body := '{}'::jsonb
       );
     $$
   );
   ```

   The database queues each media object when its message is deleted. The Edge Function removes queued objects in batches of 100. Deploy and schedule it so attached media is physically removed shortly after its message expires.
7. Copy `config.example.js` to `config.js` and enter the project URL and publishable key from Supabase's Connect panel. Keep secret and service role keys out of browser files.
8. Serve or deploy the files in this directory.

The app loads the newest 50 messages and fetches older ones as someone scrolls up. Database reads stop at 12 hours. Chat attachments accept PNG, JPEG, WebP, and GIF files up to 6 MB; animated GIF files can be selected from a device. The media bucket is private and follows room membership rules. The composer includes a small emoji picker. There is no third-party GIF search catalog or API key.

Group creation accepts a custom topic and public or private visibility. Private invite links expire after seven days and allow up to 50 uses.

## Current scope

- Global Chat, with three suggested unique guest names or a custom name.
- Public and private Group Chats, created by users.
- Group discovery and joining by public ID or link; private invite links and codes.
- Text, emoji, image, and GIF messages; quick reactions; spoiler marking; community message reports.
- Message history and attached media expire after 12 hours.
- Preview mode for working on the UI without configuring Supabase.

## Files

- `index.html`, `styles.css`, `app.js` — UI and interactions
- `config.js` — project-specific public connection values
- `config.example.js` — safe configuration template
- `supabase/migrations/202612220001_chat_foundation.sql` — database, access rules, real-time setup, and expiry
- `supabase/functions/purge-expired-media/index.ts` — scheduled private media cleanup
- `serve.mjs` — dependency-free local preview server
