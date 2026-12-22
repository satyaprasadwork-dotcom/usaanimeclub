import { createClient } from "npm:@supabase/supabase-js@2";

Deno.serve(async () => {
  const projectUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!projectUrl || !serviceRoleKey) {
    return Response.json({ error: "Supabase service configuration is missing." }, { status: 500 });
  }

  const supabase = createClient(projectUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: queued, error: queueError } = await supabase
    .from("expired_chat_media")
    .select("object_path")
    .order("queued_at", { ascending: true })
    .limit(100);

  if (queueError) return Response.json({ error: queueError.message }, { status: 500 });
  if (!queued?.length) return Response.json({ removed: 0 });

  const paths = queued.map((item) => item.object_path);
  const { error: storageError } = await supabase.storage.from("chat-media").remove(paths);
  if (storageError) return Response.json({ error: storageError.message }, { status: 500 });

  const { error: deleteError } = await supabase
    .from("expired_chat_media")
    .delete()
    .in("object_path", paths);
  if (deleteError) return Response.json({ error: deleteError.message }, { status: 500 });

  return Response.json({ removed: paths.length });
});
