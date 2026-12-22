# USA Anime Club

An anime-first live chat site with two areas: Global Chat and user-created Group Chats. Groups can be public or private. People can discover and join public groups, or join by a group link or ID. Private groups use invite links or codes.

## Local preview

The interface runs without a backend in Preview mode. Preview data is saved in this browser only; it does not sync with other people.

```powershell
node serve.mjs
```

Open <http://127.0.0.1:4173>.

## Stack

- Static HTML, CSS, and JavaScript for the current UI; no build step is required.
- Supabase Auth for anonymous guest sessions and unique display names.
- Supabase Postgres with Row Level Security for rooms, memberships, invites, and messages.
- Supabase Realtime Postgres Changes for message delivery and Presence for online counts.
- Supabase Cron for automatic message cleanup.

Postgres Changes is a straightforward MVP transport and applies the same database read rules to live events as it does to history. Supabase recommends Broadcast for rooms expecting around 3,000 or more concurrent subscribers on a single table feed, because Postgres Changes checks access for each subscriber. The current design keeps chat text only in `public.messages`, so the same 12-hour cleanup applies to both history and live events. At that scale, move live delivery to an ephemeral transport and keep its payload retention within the same 12-hour policy.

## Connect Supabase

1. Create a Supabase project and enable anonymous sign-ins under **Authentication → Sign In / Providers**.
2. Run [`supabase/migrations/202612220001_chat_foundation.sql`](supabase/migrations/202612220001_chat_foundation.sql) in the SQL Editor. It sets up chat data, access policies, Realtime, invites, reporting, and the expiry job.
3. If the migration cannot enable `pg_cron`, enable Cron from **Database → Integrations**, then run the final `cron.unschedule` and `cron.schedule` statements again. Expired messages become unreadable at 12 hours; the scheduled sweep physically deletes them within one minute.
4. Copy `config.example.js` to `config.js` and enter the project URL and publishable key from the Supabase Connect panel. Keep secret and service-role keys out of browser files.
5. Serve or deploy the files in this directory.

The app loads the newest 50 messages, then fetches earlier messages while someone scrolls up. The database limits reads to the latest 12 hours. Group creation accepts a custom topic, with public or private visibility. Private invite links expire after seven days and allow up to 50 uses.

## Current scope

- Global Chat, with three suggested guest names or a custom name.
- Public and private Group Chats, created by users.
- Group discovery and joining by public ID or link; private invite links and codes.
- Message history and automatic deletion after 12 hours.
- Spoiler marking, reactions, and community message reports.
- Preview mode for working on the UI without configuring Supabase.

## Files

- `index.html`, `styles.css`, `app.js` — UI and interactions
- `config.js` — project-specific public connection values
- `config.example.js` — safe configuration template
- `supabase/migrations/202612220001_chat_foundation.sql` — database, access rules, real-time setup, and expiry
- `serve.mjs` — dependency-free local preview server

