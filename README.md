# USA Anime Club

An anime-first live chat with Global Chat and user-created public or private Group Chats. Messages and attachments are available for 12 hours, then expire automatically. The `/guides/` page explains how to use the rooms and sharing tools.

## Stack

- Static HTML, CSS, and vanilla JavaScript for the website. There is no build step or framework runtime.
- Supabase Auth creates anonymous guest sessions; display names are selected in the app and enforced as unique in Postgres.
- Supabase Postgres stores rooms, memberships, invites, messages, reactions, and reports. Row Level Security protects the data.
- Supabase Realtime sends new messages and online presence updates to connected rooms.
- Private Supabase Storage holds image and GIF attachments. Files are limited to 6 MB.
- Supabase Cron removes expired messages. A scheduled Edge Function removes queued media objects.
- The browser loads `@supabase/supabase-js` v2 from `esm.sh`.

## Configure the live service

The site requires a Supabase project. Without its public URL and publishable key, the chat stays disconnected and does not store pretend messages.

1. Create a Supabase project and enable anonymous sign-ins under **Authentication → Sign In / Providers**.
2. Run [`supabase/migrations/202612220001_chat_foundation.sql`](supabase/migrations/202612220001_chat_foundation.sql) in the SQL Editor. This creates the chat tables, policies, Global room, private media bucket, Realtime publication, and 12-hour message cleanup.
3. If the migration cannot enable `pg_cron`, enable Cron under **Database → Integrations**, then run the migration's final `cron.unschedule` and `cron.schedule` statements again. Expired message rows become unreadable at 12 hours and the scheduled sweep physically deletes them.
4. Deploy the media cleanup function:

   ```powershell
   supabase functions deploy purge-expired-media --project-ref YOUR_PROJECT_REF
   ```

5. Store two secrets in Supabase Vault named `usaa_project_url` and `usaa_service_role_key`. Use the project URL and service role key. Keep the service role key in Vault only; never add it to `config.js`, browser code, or a public repository file.
6. Enable `pg_net` if needed, then schedule the cleanup function in the SQL Editor:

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

   The database queues each file when its message is deleted. The Edge Function removes queued objects in batches of 100.
7. Copy `config.example.js` to `config.js` and enter the project URL and publishable key from Supabase's Connect panel. Only these public client values go in the browser. Row Level Security must remain enabled.
8. Deploy the static files to the site's web root. Hostinger's current Git deployment is connected to the `main` branch; the rebuild branch is separate until the live backend has been configured.

## Product behavior

- People join Global Chat with one of three available name suggestions or a name they choose. Names are checked and stored by the live service.
- Members can create public and private rooms, browse public groups, and join or share rooms by link or ID. Private invite links expire after seven days and allow up to 50 uses.
- Messages support text, emojis, image and GIF uploads, reactions, spoiler marking, and community reports.
- The app loads the latest 50 messages and fetches older messages while someone scrolls upward. Reads stop at 12 hours; the database cleanup runs every minute.
- Image/GIF uploads are PNG, JPEG, WebP, or GIF, up to 6 MB. The media bucket is private and follows room membership rules. There is no third-party GIF search service.
- `/guides/` contains the user guide and product notes.

Postgres Changes is the current real-time message transport. Supabase recommends Broadcast for workloads with roughly 3,000 or more concurrent subscribers on one table feed because Postgres Changes checks access for each subscriber.

## Files

- `index.html`, `styles.css`, `app.js` — chat interface and interactions
- `guides/index.html` — product blog and user guides
- `config.js` — project-specific public connection values (not committed)
- `config.example.js` — safe configuration template
- `supabase/migrations/202612220001_chat_foundation.sql` — database, access rules, Realtime setup, and message expiry
- `supabase/functions/purge-expired-media/index.ts` — private media cleanup
- `serve.mjs` — dependency-free local static server
