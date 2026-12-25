(() => {
  "use strict";
  const cfg = window.USAA_CONFIG || {};
  const base = String(cfg.chatApiUrl || "").replace(/\/+$/, "");
  const apiId = String(cfg.eventsApiId || "");
  const eventsApiHttpHost = String(cfg.eventsApiHttpHost || "");
  const eventsApiRealtimeHost = String(cfg.eventsApiRealtimeHost || "");
  const region = String(cfg.region || "ap-south-1");
  const key = "usaa.guest-session.v1";
  const session = () => {
    try { return JSON.parse(localStorage.getItem(key) || "null"); } catch { return null; }
  };
  class ChatError extends Error {
    constructor(message, status = 500) { super(message); this.status = status; }
  }
  async function fetchWithTimeout(url, options = {}, timeoutMs = 12000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } catch (error) {
      if (error?.name === "AbortError") throw new ChatError("Chat request timed out. Please try again.", 408);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  async function call(path, options = {}, anonymous = false) {
    if (!base) throw new ChatError("The AWS chat backend is not configured.", 503);
    const current = session();
    if (!anonymous && !current?.access_token) throw new ChatError("Your guest session has expired. Please refresh the page.", 401);
    const headers = { ...(options.headers || {}) };
    if (options.body !== undefined) headers["content-type"] = "application/json";
    if (!anonymous) headers.authorization = current.access_token;
    const result = await fetchWithTimeout(base + path, {
      method: options.method || "GET", headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      cache: "no-store"
    });
    let data = null;
    try { data = await result.json(); } catch { /* empty response */ }
    if (!result.ok) throw new ChatError(data?.error || "Chat request failed.", result.status);
    return data;
  }
  const compatError = error => ({ message: error?.message || "Chat request failed.", status: error?.status || 500 });
  class Query {
    constructor(table) { this.table = table; this.filters = {}; this.max = 50; this.single = false; }
    select() { return this; }
    eq(k, v) { this.filters[k] = v; return this; }
    gte(k, v) { this.filters[k + "_gte"] = v; return this; }
    lt(k, v) { this.filters[k + "_lt"] = v; return this; }
    order() { return this; }
    limit(n) { this.max = n; return this; }
    maybeSingle() { this.single = true; return this.exec(); }
    then(ok, fail) { return this.exec().then(ok, fail); }
    async exec() {
      try {
        let value;
        if (this.table === "profiles") value = (await call("/api/profile")).profile;
        else if (this.table === "room_members") value = (await call("/api/rooms/members")).memberships || [];
        else if (this.table === "rooms") value = (await call("/api/rooms")).rooms || [];
        else if (this.table === "messages") {
          const q = new URLSearchParams({ limit: String(Math.min(this.max, 50)) });
          if (this.filters.created_at_lt) q.set("before", this.filters.created_at_lt);
          value = ((await call("/api/rooms/" + encodeURIComponent(this.filters.room_id) + "/messages?" + q)).messages || []).slice().reverse();
        } else throw new ChatError("Unsupported chat data.", 400);
        return { data: value, error: null };
      } catch (error) { return { data: null, error: compatError(error) }; }
    }
  }
  class Channel {
    constructor(name) {
      this.name = name; this.closed = false; this.messageCallback = null; this.presenceCallback = null;
      this.socket = null; this.reconnectTimer = null; this.presenceTimer = null; this.heartbeatTimer = null;
      this.handshakeTimer = null; this.subscribed = false;
      this.retry = 0; this.status = () => {};
      this.id = crypto.randomUUID().replace(/-/g, ""); this.presence = {};
    }
    on(type, _filter, fn) {
      if (type === "postgres_changes") this.messageCallback = fn;
      if (type === "presence") this.presenceCallback = fn;
      return this;
    }
    auth() {
      const current = session();
      return {
        Authorization: current?.access_token || "",
        host: eventsApiHttpHost || (apiId + ".appsync-api." + region + ".amazonaws.com")
      };
    }
    subscribe(fn) {
      this.status = fn || (() => {});
      if (this.name.startsWith("messages:")) this.connect();
      else { this.status("SUBSCRIBED"); this.syncPresence(); }
      return this;
    }
    connect() {
      if (this.closed) return;
      if (!apiId || !session()?.access_token) { this.status("CHANNEL_ERROR"); return; }
      const auth = btoa(JSON.stringify(this.auth())).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      const realtimeHost = eventsApiRealtimeHost || (apiId + ".appsync-realtime-api." + region + ".amazonaws.com");
      const url = "wss://" + realtimeHost + "/event/realtime";
      const ws = new WebSocket(url, ["aws-appsync-event-ws", "header-" + auth]);
      this.socket = ws;
      const armHandshakeTimeout = () => {
        clearTimeout(this.handshakeTimer);
        this.handshakeTimer = setTimeout(() => {
          if (this.closed || this.subscribed || this.socket !== ws) return;
          this.status("TIMED_OUT");
          try { ws.close(4002, "Realtime handshake timed out"); } catch { /* reconnect loop will recover */ }
        }, 8000);
      };
      armHandshakeTimeout();
      ws.onopen = () => {
        armHandshakeTimeout();
        ws.send(JSON.stringify({ type: "connection_init" }));
      };
      ws.onmessage = event => {
        let msg;
        try { msg = JSON.parse(event.data); } catch { return; }
        if (msg.type === "connection_ack") {
          armHandshakeTimeout();
          ws.send(JSON.stringify({
            type: "subscribe", id: this.id, channel: "/chat/" + this.name.slice(9),
            authorization: this.auth()
          }));
        } else if (msg.type === "subscribe_success") {
          this.subscribed = true;
          clearTimeout(this.handshakeTimer);
          this.retry = 0; this.status("SUBSCRIBED");
        } else if (msg.type === "subscribe_error" || msg.type === "broadcast_error") {
          this.status("CHANNEL_ERROR");
          if (msg.type === "subscribe_error") {
            try { ws.close(4001, "Subscription failed"); } catch { /* reconnect on close */ }
          }
        } else if (msg.type === "data") {
          for (const eventValue of (Array.isArray(msg.event) ? msg.event : [msg.event])) {
            try {
              const data = typeof eventValue === "string" ? JSON.parse(eventValue) : eventValue;
              if (data.type === "reaction") this.messageCallback?.({ eventType: "REACTION", new: data });
              else if (data.id) this.messageCallback?.({ eventType: "INSERT", new: data });
            } catch { /* ignore invalid event */ }
          }
        }
      };
      ws.onerror = () => { if (!this.closed) this.status("CHANNEL_ERROR"); };
      ws.onclose = () => {
        clearTimeout(this.handshakeTimer);
        this.subscribed = false;
        if (this.closed) return;
        this.status("TIMED_OUT");
        const wait = Math.min(15000, 500 * (2 ** Math.min(this.retry++, 5))) + Math.random() * 400;
        this.reconnectTimer = setTimeout(() => this.connect(), wait);
      };
    }
    async syncPresence() {
      if (this.closed || !this.name.startsWith("presence:room:")) return;
      const room = encodeURIComponent(this.name.slice("presence:room:".length));
      try {
        const count = Number((await call("/api/rooms/" + room + "/online")).online || 0);
        this.presence = {};
        for (let i = 0; i < count; i++) this.presence["online-" + i] = [{ user_id: "online-" + i }];
        this.presenceCallback?.({ event: "sync" });
      } catch { /* leave chat connected when presence is briefly unavailable */ }
      this.presenceTimer = setTimeout(() => this.syncPresence(), 15000);
    }
    presenceState() { return this.presence; }
    async track(info) {
      if (!this.name.startsWith("presence:room:")) return;
      const room = encodeURIComponent(this.name.slice("presence:room:".length));
      const ping = () => call("/api/rooms/" + room + "/presence", { method: "PUT", body: info }).catch(() => {});
      await ping();
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = setInterval(ping, 30000);
    }
    close() {
      this.closed = true;
      clearTimeout(this.reconnectTimer);
      clearTimeout(this.presenceTimer);
      clearInterval(this.heartbeatTimer);
      if (this.socket) {
        try { this.socket.close(); } catch { /* already closed */ }
      }
    }
  }
  class AwsChatClient {
    constructor() {
      this.auth = {
        getSession: async () => {
          const current = session();
          return { data: { session: current ? { user: current.user, access_token: current.access_token } : null }, error: null };
        },
        signInAnonymously: async () => {
          try {
            const guest = await call("/api/session", { method: "POST", body: {} }, true);
            const current = { user: { id: guest.user_id }, access_token: guest.token };
            localStorage.setItem(key, JSON.stringify(current));
            return { data: { session: current }, error: null };
          } catch (error) { return { data: { session: null }, error: compatError(error) }; }
        },
        clearSession: () => {
          try { localStorage.removeItem(key); } catch { /* storage can be unavailable */ }
        }
      };
      this.realtime = { setAuth: async () => {} };
      this.storage = { from: () => ({
        upload: async (path, file, opts = {}) => {
          try {
            const room = path.split("/")[0], contentType = opts.contentType || file.type;
            const grant = await call("/api/media/upload", {
              method: "POST", body: { path, room_id: room, content_type: contentType, size: file.size }
            });
            const payload = new FormData();
            for (const [key, value] of Object.entries(grant.fields || {})) payload.append(key, value);
            payload.append("file", file);
            const result = await fetchWithTimeout(grant.upload_url, { method: "POST", body: payload }, 30000);
            if (!result.ok) throw new ChatError("The attachment could not be uploaded.", result.status);
            return { data: { path }, error: null };
          } catch (error) { return { data: null, error: compatError(error) }; }
        },
        download: async path => {
          try {
            const grant = await call("/api/media/download?path=" + encodeURIComponent(path));
            const result = await fetchWithTimeout(grant.download_url, {}, 20000);
            if (!result.ok) throw new ChatError("The attachment is no longer available.", result.status);
            return { data: await result.blob(), error: null };
          } catch (error) { return { data: null, error: compatError(error) }; }
        },
        remove: async paths => {
          try {
            for (const path of (Array.isArray(paths) ? paths : [paths])) await call("/api/media/remove", { method: "POST", body: { path } });
            return { data: paths, error: null };
          } catch (error) { return { data: null, error: compatError(error) }; }
        }
      }) };
    }
    from(name) { return new Query(name); }
    channel(name) { return new Channel(name); }
    async removeChannel(channel) { channel?.close(); return "ok"; }
    async rpc(name, args = {}) {
      try {
        let data;
        if (name === "suggest_display_names") data = (await call("/api/profile/suggestions")).suggestions;
        else if (name === "claim_display_name") data = (await call("/api/profile", { method: "PUT", body: { display_name: args.p_display_name } })).profile;
        else if (name === "join_public_room") data = await call("/api/rooms/" + encodeURIComponent(args.p_room_id) + "/join", { method: "POST", body: {} });
        else if (name === "create_room") data = await call("/api/rooms", { method: "POST", body: { name: args.p_name, description: args.p_description, topic: args.p_topic, visibility: args.p_visibility } });
        else if (name === "join_private_room") data = await call("/api/invites/join", { method: "POST", body: { invite_code: args.p_invite_code } });
        else if (name === "preview_private_room") data = (await call("/api/invites/preview", { method: "POST", body: { invite_code: args.p_invite_code } })).room;
        else if (name === "send_message") data = (await call("/api/rooms/" + encodeURIComponent(args.p_room_id) + "/messages", { method: "POST", body: { body: args.p_body, is_spoiler: args.p_is_spoiler, media_path: args.p_media_path, media_kind: args.p_media_kind, reply_to_id: args.p_reply_to_id } })).message;
        else if (name === "toggle_message_reaction") data = (await call("/api/messages/" + encodeURIComponent(args.p_message_id) + "/reactions", { method: "POST", body: { emoji: args.p_emoji } })).reactions;
        else if (name === "report_message") data = await call("/api/messages/" + encodeURIComponent(args.p_message_id) + "/report", { method: "POST", body: { reason: args.p_reason } });
        else if (name === "create_room_invite") data = (await call("/api/rooms/" + encodeURIComponent(args.p_room_id) + "/invites", { method: "POST", body: {} })).invite_code;
        else throw new ChatError("Unsupported chat action: " + name, 400);
        return { data, error: null };
      } catch (error) { return { data: null, error: compatError(error) }; }
    }
  }
  window.USAAChat = { createClient: async () => new AwsChatClient() };
})();

