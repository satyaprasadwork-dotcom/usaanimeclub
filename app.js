(() => {
  "use strict";

  const TWELVE_HOURS = 12 * 60 * 60 * 1000;
  const STORE_KEY = "usaa-club-demo-v1";
  const palettes = ["#ffd6da", "#d6ebff", "#d9f5ea", "#ffe9c9", "#eadbff", "#d4f3f4"];
  const seedRooms = [
    { id: "global", slug: "global", name: "Global chat", emoji: "🌸", topic: "Everything anime", visibility: "public", description: "All anime. All eras. Come as you are.", online: 128, color: "#ffe1ed", isMain: true },
    { id: "frieren", slug: "frieren-after-hours", name: "Frieren after hours", emoji: "🌙", topic: "Frieren theories", visibility: "public", description: "A quiet little group for long journeys and big feelings.", online: 53, color: "#e8e2ff", isCustom: true, isMember: true },
    { id: "shonen", slug: "shonen-hype", name: "Shonen hype club", emoji: "⚡", topic: "Shonen anime", visibility: "public", description: "Training arcs, rivalries, and all-time great moments.", online: 67, color: "#ffead7", isCustom: true, isMember: true },
    { id: "late-night", slug: "late-night-niche", name: "Late-night niche anime", emoji: "🛸", topic: "Hidden gems", visibility: "public", description: "For shows you love recommending one person at a time.", online: 22, color: "#def3e9", isCustom: true, isMember: true }
  ];

  const seedMessages = {
    global: [
      { id: "g1", display_name: "MoonlitMochi", body: "the best anime opening is the one you never skip even after 8 years. no debate ✨", created_at: ago(34), reactions: { "✨": 5, "💜": 2 }, badge: "REGULAR" },
      { id: "g2", display_name: "pixel_senpai", body: "currently building a watchlist that is somehow 90% shows people say will emotionally destroy me", created_at: ago(29), reactions: { "😭": 3 }, badge: "" },
      { id: "g3", display_name: "TinyTangerine", body: "@MoonlitMochi this is how they get you. next thing you know you're rewatching the whole series", created_at: ago(24), reactions: { "🤝": 2 }, badge: "" },
      { id: "g4", display_name: "CometKitsune", body: "just made a group for Frieren theories if anyone wants to chat 🌸", created_at: ago(18), reactions: { "👀": 4, "✨": 1 }, badge: "GROUP HOST" },
      { id: "g5", display_name: "NoriAndChill", body: "tiny reminder: please use spoiler tags for fresh episodes so everyone can enjoy at their own pace 💌", created_at: ago(13), reactions: { "💜": 6 }, badge: "MOD" },
      { id: "g6", display_name: "MapleMoon", body: "what's a comfort anime you can put on literally any day? mine changes every season lol", created_at: ago(8), reactions: { "🍵": 2 }, badge: "" },
      { id: "g7", display_name: "sora_skies", body: "the cozy slice-of-life corner is where i go to feel like my brain has a soft blanket", created_at: ago(3), reactions: { "☁️": 3 }, badge: "" }
    ],
    frieren: [
      { id: "f1", display_name: "quietspell", body: "no spoilers, just here to say the little details in this story are so thoughtful 🌙", created_at: ago(21), reactions: { "🌙": 5 }, badge: "" }
    ],
    shonen: [
      { id: "s1", display_name: "powerup_arc", body: "best training arc that actually changed the character? go go go ⚡", created_at: ago(31), reactions: { "⚡": 3 }, badge: "" }
    ],
    "late-night": [
      { id: "l1", display_name: "deepcut_dreamer", body: "drop a hidden gem that deserves way more love", created_at: ago(11), reactions: { "💎": 2 }, badge: "" }
    ]
  };

  const state = {
    rooms: seedRooms.map(room => ({ ...room })),
    messages: {},
    user: null,
    sb: null,
    mode: "demo",
    activeRoomId: "global",
    activeChannels: [],
    showInfo: false,
    spoiler: false,
    groupFilter: "All",
    nameChoices: [],
    roomInvites: {},
    history: {},
    loadingOlder: false,
    toastTimer: null,
    pendingFile: null,
    pendingObjectUrl: null,
    mediaUrls: new Map(),
    mediaRequests: new Map(),
    loading: false
  };

  const $ = selector => document.querySelector(selector);
  const els = {
    roomList: $("#roomList"), messages: $("#messages"), roomTitle: $("#roomTitle"), roomDescription: $("#roomDescription"), roomEmoji: $("#roomEmoji"),
    roomEyebrow: $("#roomEyebrow"), crumbRoom: $("#crumbRoom"), roomPrivacy: $("#roomPrivacy"), heroOnline: $("#heroOnline"), topOnline: $("#topOnline"),
    suggestedRooms: $("#suggestedRooms"), roomGrid: $("#roomGrid"), chatView: $("#chatView"), directoryView: $("#directoryView"), messageInput: $("#messageInput"), charCount: $("#charCount"),
    nameModal: $("#nameModal"), nameSuggestions: $("#nameSuggestions"), nameInput: $("#nameInput"), nameError: $("#nameError"), toast: $("#toast"), connectionBadge: $("#connectionBadge"),
    createModal: $("#createModal"), inviteModal: $("#inviteModal"), spoilerToggle: $("#spoilerToggle"), sidebar: $("#sidebar"), mobileScrim: $("#mobileScrim"),
    attachInput: $("#attachInput"), gifInput: $("#gifInput"), attachmentPreview: $("#attachmentPreview"), attachmentThumb: $("#attachmentThumb"), attachmentLabel: $("#attachmentLabel"), emojiPicker: $("#emojiPicker")
  };

  function ago(minutes) { return new Date(Date.now() - minutes * 60 * 1000).toISOString(); }
  function clone(value) { return JSON.parse(JSON.stringify(value)); }
  function escapeHtml(value) { return String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]); }
  function formatTime(value) { return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(value)); }
  function currentRoom() { return state.rooms.find(room => String(room.id) === String(state.activeRoomId)) || state.rooms[0]; }
  function activeMessages() { return (state.messages[state.activeRoomId] || []).filter(message => Date.now() - new Date(message.created_at).getTime() < TWELVE_HOURS); }
  function localState() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || "{}"); } catch { return {}; }
  }
  function saveLocal() {
    if (state.mode !== "demo") return;
    const messages = {};
    for (const [roomId, rows] of Object.entries(state.messages)) messages[roomId] = rows.filter(row => Date.now() - new Date(row.created_at).getTime() < TWELVE_HOURS);
    localStorage.setItem(STORE_KEY, JSON.stringify({ displayName: state.user?.display_name || "", customRooms: state.rooms.filter(room => room.isCustom), messages, roomInvites: state.roomInvites }));
  }
  function setModeBadge(text, kind) {
    if (!els.connectionBadge) return;
    els.connectionBadge.textContent = text;
    els.connectionBadge.className = `connection-pill ${kind || ""}`;
  }
  function showToast(message) {
    els.toast.textContent = message;
    els.toast.classList.add("show");
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => els.toast.classList.remove("show"), 2600);
  }
  function makeNameSuggestions() {
    const first = ["Sunny", "Moonlit", "Tiny", "Velvet", "Pixel", "Mochi", "Dreamy", "Cosmic", "Mellow", "Lucky", "Cherry", "Cloudy", "Little", "Sleepy", "Starry", "Nori"];
    const second = ["Kitsune", "Senpai", "Comet", "Tangerine", "Panda", "Miso", "Ramen", "Sakura", "Sprite", "Otaku", "Neko", "Raccoon", "Koi", "Onigiri", "Boba", "Moon"];
    const choices = new Set();
    while (choices.size < 3) choices.add(`${first[Math.floor(Math.random() * first.length)]}${second[Math.floor(Math.random() * second.length)]}${Math.floor(10000 + Math.random() * 90000)}`);
    state.nameChoices = [...choices];
    paintNameSuggestions();
  }
  function paintNameSuggestions() {
    els.nameSuggestions.innerHTML = state.nameChoices.map(name => `<button class="name-pick" type="button" data-name="${escapeHtml(name)}">${escapeHtml(name)}</button>`).join("");
  }
  async function renderNameSuggestions() {
    makeNameSuggestions();
    els.nameInput.value = "";
    els.nameError.textContent = "";
    if (state.mode === "live" && state.sb) {
      const { data, error } = await state.sb.rpc("suggest_display_names");
      if (!error && Array.isArray(data) && data.length === 3) { state.nameChoices = data; paintNameSuggestions(); }
    }
  }
  function setUser(name, id = "guest") {
    state.user = { id, display_name: name, color: palettes[Math.abs(hash(name)) % palettes.length] };
    $("#profileName").textContent = name;
    $("#profileAvatar").textContent = name.trim().charAt(0).toUpperCase() || "?";
    $("#profileAvatar").style.background = state.user.color;
  }
  function hash(value) { let result = 0; for (const char of String(value)) result = ((result << 5) - result + char.charCodeAt(0)) | 0; return result; }

  function renderRoomList() {
    const visible = state.rooms.filter(room => room.id !== "global" && !room.isMain && room.isMember).slice(0, 9);
    els.roomList.innerHTML = visible.length
      ? visible.map(room => `<button class="room-item ${String(room.id) === String(state.activeRoomId) ? "is-active" : ""}" type="button" data-room="${escapeHtml(room.id)}"><span class="room-item-icon" style="--room-color:${escapeHtml(room.color || "#e8e2ff")}">${escapeHtml(room.name.trim().charAt(0).toUpperCase())}</span><span class="room-item-name">${escapeHtml(room.name)}</span>${room.visibility === "private" ? `<span class="room-item-lock" aria-label="Private">●</span>` : ""}</button>`).join("")
      : `<div class="room-list-empty">Your joined groups show up here.</div>`;
  }

  function renderRoomHeader() {
    const room = currentRoom();
    els.roomTitle.textContent = room.name;
    els.roomDescription.textContent = room.description || "A little space for the things you love.";
    els.roomEmoji.textContent = room.isMain || room.id === "global" ? "#" : (room.name.trim().charAt(0).toUpperCase() || "#");
    els.roomEmoji.style.setProperty("--room-color", room.color || "#ffe1ed");
    els.crumbRoom.textContent = room.name;
    els.roomEyebrow.textContent = room.isMain || room.id === "global" ? "GLOBAL CHAT" : (room.topic || "GROUP CHAT").toUpperCase();
    const online = room.online || 1;
    els.heroOnline.textContent = online;
    els.topOnline.textContent = online;
    els.roomPrivacy.textContent = room.visibility === "private" ? "Private" : "Public";
    renderRoomList();
    renderSuggestedRooms();
  }

  function renderMessage(message) {
    const name = message.display_name || message.profile?.display_name || "Anime fan";
    const color = message.avatar_color || palettes[Math.abs(hash(name)) % palettes.length];
    const reactions = message.reactions || {};
    let content;
    if (message.is_spoiler && !message.revealed) {
      content = `<div class="spoiler-card"><strong>Spoiler hidden</strong><button type="button" data-reveal="${escapeHtml(message.id)}">Show</button></div>`;
    } else {
      const safeBody = escapeHtml(message.body || "").replace(/\n/g, "<br>").replace(/(@[\w-]+)/g, '<span class="mention">$1</span>');
      const media = message.media_data_url
        ? `<figure class="message-media ${message.media_kind === "gif" ? "is-gif" : ""}"><img src="${escapeHtml(message.media_data_url)}" alt="${message.media_kind === "gif" ? "Shared GIF" : "Shared image"}" loading="lazy" /></figure>`
        : message.media_path
          ? `<figure class="message-media ${message.media_kind === "gif" ? "is-gif" : ""}"><img data-media-path="${escapeHtml(message.media_path)}" alt="${message.media_kind === "gif" ? "Shared GIF" : "Shared image"}" loading="lazy" /></figure>`
          : "";
      content = `${safeBody ? `<div class="message-body ${message.is_spoiler ? "spoiler-reveal" : ""}">${safeBody}</div>` : ""}${media}`;
    }
    const badge = message.badge ? `<span class="message-badge">${escapeHtml(message.badge)}</span>` : "";
    const reactionButtons = Object.entries(reactions).map(([emoji, count]) => `<button class="reaction" type="button" data-reaction="${escapeHtml(emoji)}" data-message="${escapeHtml(message.id)}">${escapeHtml(emoji)} <span>${count}</span></button>`).join("");
    const ownMessage = message.user_id && state.user && String(message.user_id) === String(state.user.id);
    return `<article class="chat-message ${ownMessage ? "from-me" : ""}" data-message-row="${escapeHtml(message.id)}"><span class="message-avatar" style="--avatar-bg:${escapeHtml(color)}">${escapeHtml(name.trim().charAt(0).toUpperCase() || "•")}</span><div class="message-main"><div class="message-head"><strong class="message-name">${escapeHtml(name)}</strong>${badge}<time class="message-time" datetime="${escapeHtml(message.created_at)}">${formatTime(message.created_at)}</time></div><div class="message-bubble">${content}</div>${reactionButtons ? `<div class="message-reactions">${reactionButtons}</div>` : ""}</div><div class="message-actions"><button class="message-action" type="button" aria-label="React with a heart" data-quick-reaction="❤️" data-message="${escapeHtml(message.id)}">♡</button><button class="message-action" type="button" aria-label="Report message" data-report="${escapeHtml(message.id)}">···</button></div></article>`;
  }

  function renderRoomInfo() {
    const room = currentRoom();
    const groupId = room.id === "global" || room.isMain ? "" : `<button class="copy-room-id" type="button" data-copy-room-id="${escapeHtml(room.id)}">Copy group ID <span>↗</span></button>`;
    return `<div class="room-info-panel"><span class="room-info-emoji">${escapeHtml(room.emoji || "#")}</span><h2>${escapeHtml(room.name)}</h2><p>${escapeHtml(room.description || "A welcoming space for fans.")}</p><div class="room-info-tags"><span>${escapeHtml(room.topic || "Anime")}</span><span>${room.visibility === "private" ? "Invite only" : "Open to everyone"}</span></div>${groupId}<div class="room-info-retention"><strong>Messages disappear after 12 hours.</strong></div></div>`;
  }

  function renderMessages(scrollToBottom = true) {
    if (state.showInfo) {
      els.messages.innerHTML = renderRoomInfo();
      return;
    }
    const rows = activeMessages().slice(-100);
    if (!rows.length) {
      els.messages.innerHTML = `<div class="empty-chat"><div>✧</div><h3>It’s a little quiet in here.</h3><p>Be the first to say hi and make the room feel like home.</p></div>`;
    } else {
      els.messages.innerHTML = `<div class="day-divider"><span>THE LAST 12 HOURS</span></div>${rows.map(renderMessage).join("")}`;
      hydrateMediaImages();
    }
    if (scrollToBottom) requestAnimationFrame(() => { els.messages.scrollTop = els.messages.scrollHeight; });
  }

  function renderSuggestedRooms() {
    const choices = state.rooms.filter(room => room.id !== state.activeRoomId && room.id !== "global" && room.visibility === "public").slice(0, 3);
    els.suggestedRooms.innerHTML = choices.length
      ? choices.map(room => `<button class="suggestion-room" type="button" data-room="${escapeHtml(room.id)}"><span class="suggestion-art" style="--room-color:${escapeHtml(room.color || "#e8e2ff")}">${escapeHtml(room.name.trim().charAt(0).toUpperCase())}</span><span class="suggestion-copy"><strong>${escapeHtml(room.name)}</strong><small>${escapeHtml(room.topic || "Fans")} · ${escapeHtml(room.online || 1)} online</small></span><span class="suggestion-live">↗</span></button>`).join("")
      : `<div class="suggestions-empty">No public groups yet. Create one and start the conversation.</div>`;
  }

  function renderDirectory() {
    const query = $("#roomSearch").value.trim().toLowerCase();
    const rooms = state.rooms.filter(room => {
      if (room.id === "global" || room.isMain) return false;
      if (room.visibility === "private" && !room.isMember) return false;
      const matchesCategory = state.groupFilter === "All" || room.visibility === state.groupFilter.toLowerCase();
      const matchesQuery = !query || `${room.name} ${room.description} ${room.topic}`.toLowerCase().includes(query);
      return matchesCategory && matchesQuery;
    });
    els.roomGrid.innerHTML = rooms.length ? rooms.map(room => `<article class="room-card"><div class="room-card-top"><span class="room-card-art" style="--tile:${escapeHtml(room.color || "#f4e8ff")}">${escapeHtml(room.emoji || "✦")}</span><span class="room-card-count"><i></i>${escapeHtml(room.online || 1)} here now</span></div>${room.visibility === "private" ? `<span class="private-lock">⌑ PRIVATE</span>` : ""}<h3>${escapeHtml(room.name)}</h3><p>${escapeHtml(room.description || "Find your people and talk about the things you love.")}</p><div class="room-card-bottom"><span class="topic-chip">${escapeHtml(room.topic || "Anime")}</span><button class="join-room-button" type="button" data-room="${escapeHtml(room.id)}">${room.isMember ? (String(room.id) === String(state.activeRoomId) ? "You’re here ✓" : "Open ↗") : "Join group ↗"}</button></div></article>`).join("") : `<div class="empty-directory"><span>✦</span><strong>No groups found yet.</strong><small>Start one, or search for a group by topic.</small></div>`;
    const heading = $("#directoryHeading");
    if (heading) heading.textContent = `${state.groupFilter} groups`;
  }

  function openDirectory() {
    state.showInfo = false;
    els.chatView.classList.add("hidden");
    els.directoryView.classList.remove("hidden");
    document.querySelectorAll(".nav-item").forEach(button => button.classList.toggle("is-active", button.dataset.view === "groups"));
    renderDirectory();
    closeSidebar();
  }

  async function setActiveRoom(roomId) {
    const room = state.rooms.find(item => String(item.id) === String(roomId));
    if (!room) return;
    if (room.visibility === "private" && !room.isMember) {
      showToast("This is a private group. Ask a friend for an invite link.");
      return;
    }
    if (state.mode === "live" && room.visibility === "public" && !room.isMember && !room.isMain) {
      const { error } = await state.sb.rpc("join_public_room", { p_room_id: room.id });
      if (error) { showToast("Couldn’t join this group. Try again."); return; }
      room.isMember = true;
    }
    if (state.sb) {
      for (const channel of state.activeChannels) {
        try { await state.sb.removeChannel(channel); } catch { /* reconnect can recover */ }
      }
      state.activeChannels = [];
    }
    state.activeRoomId = room.id;
    state.showInfo = false;
    els.chatView.classList.remove("hidden");
    els.directoryView.classList.add("hidden");
    document.querySelectorAll(".nav-item").forEach(button => button.classList.toggle("is-active", button.dataset.view === "live"));
    renderRoomHeader();
    if (state.mode === "live") await loadLiveMessages(room.id);
    else renderMessages();
    closeSidebar();
  }

  function closeSidebar() { els.sidebar.classList.remove("is-open"); els.mobileScrim.classList.remove("is-open"); }

  async function initSupabase() {
    const config = window.USAA_CONFIG || {};
    if (!config.supabaseUrl || !config.supabasePublishableKey) return false;
    try {
      const { createClient } = await import("https://esm.sh/@supabase/supabase-js@2");
      state.sb = createClient(config.supabaseUrl, config.supabasePublishableKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
      let { data: { session } } = await state.sb.auth.getSession();
      if (!session) {
        const result = await state.sb.auth.signInAnonymously();
        if (result.error) throw result.error;
        session = result.data.session;
      }
      const profileResult = await state.sb.from("profiles").select("id,display_name").eq("id", session.user.id).maybeSingle();
      state.mode = "live";
      if (profileResult.error) throw profileResult.error;
      state.user = { id: session.user.id, display_name: profileResult.data?.display_name || "", color: palettes[Math.abs(hash(profileResult.data?.display_name || session.user.id)) % palettes.length] };
      setModeBadge("LIVE CLUB", "live");
      await loadLiveRooms();
      if (state.user.display_name) {
        setUser(state.user.display_name, session.user.id);
        els.nameModal.classList.add("hidden");
      }
      return true;
    } catch (error) {
      console.error("Supabase connection failed; using local preview:", error);
      state.sb = null;
      state.mode = "demo";
      setModeBadge("PREVIEW MODE", "preview");
      showToast("Couldn’t connect to the live service. Showing a local preview.");
      return false;
    }
  }

  async function loadLiveRooms() {
    const { data: memberships, error: membershipError } = await state.sb.from("room_members").select("room_id");
    if (membershipError) throw membershipError;
    const { data, error } = await state.sb.from("rooms").select("id,slug,name,description,topic,visibility,created_by").order("created_at", { ascending: true });
    if (error) throw error;
    if (!data?.length) return;
    const joined = new Set((memberships || []).map(row => String(row.room_id)));
    state.rooms = data.map((room, index) => ({ ...room, emoji: emojiFor(room.topic, room.slug), color: palettes[index % palettes.length], online: 1, isMain: room.slug === "global", isMember: joined.has(String(room.id)) }));
    if (!state.rooms.some(room => String(room.id) === String(state.activeRoomId))) state.activeRoomId = state.rooms.find(room => room.slug === "global")?.id || state.rooms[0].id;
    renderRoomHeader();
  }

  function emojiFor(topic, slug) {
    if (slug === "global") return "🌸";
    return ({ anime: "📺", manga: "📚", manhwa: "🪷", novel: "📖", fantasy: "🪄", frieren: "🌙", shonen: "⚡", romance: "💗" })[`${topic} ${slug}`.toLowerCase().match(/anime|manga|manhwa|novel|fantasy|frieren|shonen|romance/)?.[0]] || "✦";
  }

  async function loadLiveMessages(roomId) {
    if (!state.sb) return;
    const cutoff = new Date(Date.now() - TWELVE_HOURS).toISOString();
    const { data, error } = await state.sb.from("messages").select("id,room_id,user_id,display_name,body,is_spoiler,media_path,media_kind,reactions,created_at").eq("room_id", roomId).gte("created_at", cutoff).order("created_at", { ascending: false }).limit(50);
    if (error) {
      console.error(error);
      showToast("Messages couldn’t load. Please try reconnecting.");
      return;
    }
    state.messages[roomId] = (data || []).reverse();
    state.history[roomId] = { hasMore: (data || []).length === 50 };
    renderMessages();
    await subscribeRoom(roomId);
  }

  async function loadOlderMessages() {
    if (state.mode !== "live" || !state.sb || state.loadingOlder) return;
    const roomId = state.activeRoomId;
    const history = state.history[roomId];
    const rows = state.messages[roomId] || [];
    if (!history?.hasMore || !rows.length) return;
    state.loadingOlder = true;
    const beforeHeight = els.messages.scrollHeight;
    const beforeTop = els.messages.scrollTop;
    const cutoff = new Date(Date.now() - TWELVE_HOURS).toISOString();
    const oldest = rows[0];
    const { data, error } = await state.sb.from("messages").select("id,room_id,user_id,display_name,body,is_spoiler,media_path,media_kind,reactions,created_at").eq("room_id", roomId).gte("created_at", cutoff).lt("created_at", oldest.created_at).order("created_at", { ascending: false }).limit(50);
    if (error) {
      showToast("Older messages couldn’t load. Try again in a moment.");
      state.loadingOlder = false;
      return;
    }
    const older = (data || []).reverse();
    if (!older.length) history.hasMore = false;
    else {
      const seen = new Set(rows.map(row => String(row.id)));
      state.messages[roomId] = [...older.filter(row => !seen.has(String(row.id))), ...rows];
      history.hasMore = older.length === 50;
      renderMessages(false);
      els.messages.scrollTop = beforeTop + (els.messages.scrollHeight - beforeHeight);
    }
    state.loadingOlder = false;
  }

  async function subscribeRoom(roomId) {
    if (!state.sb) return;
    await state.sb.realtime.setAuth();
    const room = state.rooms.find(item => String(item.id) === String(roomId));
    const messages = state.sb.channel(`messages:${roomId}`);
    messages.on("postgres_changes", { event: "*", schema: "public", table: "messages", filter: `room_id=eq.${roomId}` }, payload => {
      if (payload.eventType === "DELETE") {
        const list = state.messages[roomId] || [];
        state.messages[roomId] = list.filter(row => String(row.id) !== String(payload.old?.id));
        if (String(roomId) === String(state.activeRoomId)) renderMessages(false);
        return;
      }
      const row = payload?.new;
      if (!row || Date.now() - new Date(row.created_at).getTime() >= TWELVE_HOURS) return;
      upsertLiveMessage(row);
    });
    const presence = state.sb.channel(`presence:room:${roomId}`, { config: { private: true, presence: { key: state.user.id } } });
    presence.on("presence", { event: "sync" }, () => {
      const participants = presence.presenceState();
      const count = Object.values(participants).reduce((sum, list) => sum + list.length, 0);
      if (room) room.online = Math.max(1, count);
      if (String(roomId) === String(state.activeRoomId)) renderRoomHeader();
    });
    state.activeChannels = [messages, presence];
    messages.subscribe(status => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") showToast("Live updates paused. Refresh to reconnect.");
    });
    presence.subscribe(async status => {
      if (status === "SUBSCRIBED") {
        await presence.track({ user_id: state.user.id, display_name: state.user.display_name, joined_at: new Date().toISOString() });
      }
    });
  }

  function upsertLiveMessage(message) {
    const list = state.messages[message.room_id] || (state.messages[message.room_id] = []);
    const existing = list.find(row => String(row.id) === String(message.id));
    if (existing) Object.assign(existing, message);
    else list.push(message);
    if (String(message.room_id) === String(state.activeRoomId) && !state.showInfo) renderMessages(!existing);
  }

  const appendLiveMessage = upsertLiveMessage;

  function hydrateMediaImages() {
    if (!state.sb || state.mode !== "live") return;
    document.querySelectorAll("img[data-media-path]").forEach(image => {
      const path = image.dataset.mediaPath;
      if (state.mediaUrls.has(path)) { image.src = state.mediaUrls.get(path); return; }
      let request = state.mediaRequests.get(path);
      if (!request) {
        request = state.sb.storage.from("chat-media").download(path).then(({ data, error }) => {
          if (error || !data) throw error || new Error("Image unavailable");
          const url = URL.createObjectURL(data);
          state.mediaUrls.set(path, url);
          return url;
        }).finally(() => state.mediaRequests.delete(path));
        state.mediaRequests.set(path, request);
      }
      request.then(url => { if (image.isConnected) image.src = url; }).catch(() => { if (image.isConnected) image.alt = "This image is no longer available"; });
    });
  }

  function cleanupExpiredMediaUrls() {
    const activePaths = new Set(Object.values(state.messages).flatMap(rows => rows
      .filter(row => Date.now() - new Date(row.created_at).getTime() < TWELVE_HOURS)
      .map(row => row.media_path).filter(Boolean)));
    for (const [path, url] of state.mediaUrls) {
      if (!activePaths.has(path)) { URL.revokeObjectURL(url); state.mediaUrls.delete(path); }
    }
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error || new Error("Could not read this file"));
      reader.readAsDataURL(file);
    });
  }

  function clearPendingAttachment() {
    if (state.pendingObjectUrl) URL.revokeObjectURL(state.pendingObjectUrl);
    state.pendingObjectUrl = null;
    state.pendingFile = null;
    els.attachmentThumb.removeAttribute("src");
    els.attachmentLabel.textContent = "";
    els.attachmentPreview.classList.add("hidden");
    els.attachInput.value = "";
    els.gifInput.value = "";
  }

  function attachmentMimeType(file) {
    const byExtension = ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" })[file.name.split(".").pop().toLowerCase()];
    return file.type || byExtension || "";
  }

  function selectAttachment(file, requestedKind) {
    if (!file) return;
    const type = attachmentMimeType(file);
    const kind = type === "image/gif" ? "gif" : "image";
    const allowed = ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(type);
    const maxBytes = state.mode === "live" ? 6 * 1024 * 1024 : 1024 * 1024;
    if (!allowed || (requestedKind === "gif" && kind !== "gif")) { showToast(requestedKind === "gif" ? "Choose a GIF file." : "Choose a PNG, JPG, or WebP image."); return; }
    if (file.size > maxBytes) { showToast(state.mode === "live" ? "Images and GIFs must be 6 MB or smaller." : "Preview attachments must be 1 MB or smaller."); return; }
    clearPendingAttachment();
    state.pendingFile = file;
    state.pendingObjectUrl = URL.createObjectURL(file);
    els.attachmentThumb.src = state.pendingObjectUrl;
    els.attachmentLabel.textContent = `${kind === "gif" ? "GIF" : "Image"} · ${file.name}`;
    els.attachmentPreview.classList.remove("hidden");
    els.messageInput.focus();
  }

  async function claimName(name) {
    const clean = name.trim().replace(/\s+/g, " ");
    if (!/^[\p{L}\p{N}_ -]{3,24}$/u.test(clean)) {
      els.nameError.textContent = "Use 3–24 letters, numbers, spaces, _ or -.";
      return false;
    }
    els.nameError.textContent = "";
    if (state.mode === "live" && state.sb) {
      const { data, error } = await state.sb.rpc("claim_display_name", { p_display_name: clean });
      if (error || !data) {
        els.nameError.textContent = error?.message?.includes("taken") || data === false ? "That name is taken. Pick another one." : "That name didn’t stick. Try again.";
        return false;
      }
      setUser(clean, state.user?.id);
    } else {
      setUser(clean, "guest");
      saveLocal();
    }
    els.nameModal.classList.add("hidden");
    const params = new URLSearchParams(window.location.search);
    const roomKey = params.get("room");
    const linkedRoom = roomKey && state.rooms.find(room => String(room.id) === roomKey || room.slug === roomKey);
    await setActiveRoom(linkedRoom?.visibility === "public" ? linkedRoom.id : state.activeRoomId);
    if (params.has("invite")) { els.inviteModal.classList.remove("hidden"); $("#inviteInput").value = window.location.href; }
    else if (roomKey && linkedRoom?.visibility !== "public") { els.inviteModal.classList.remove("hidden"); $("#inviteInput").value = roomKey; }
    showToast(`Welcome in, ${clean} ✦`);
    return true;
  }

  async function sendMessage(body) {
    const text = body.trim();
    const file = state.pendingFile;
    if ((!text && !file) || !state.user) return false;
    const mediaType = file ? attachmentMimeType(file) : "";
    const mediaKind = mediaType === "image/gif" ? "gif" : file ? "image" : null;
    if (state.mode === "live" && state.sb) {
      let mediaPath = null;
      if (file) {
        const extension = ({ "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" })[mediaType];
        mediaPath = `${state.activeRoomId}/${state.user.id}/${crypto.randomUUID()}.${extension}`;
        const { error: uploadError } = await state.sb.storage.from("chat-media").upload(mediaPath, file, { cacheControl: "0", upsert: false, contentType: mediaType });
        if (uploadError) { showToast("That image couldn’t upload. Try again."); return false; }
      }
      const { data, error } = await state.sb.rpc("send_message", { p_room_id: state.activeRoomId, p_body: text, p_is_spoiler: state.spoiler, p_media_path: mediaPath, p_media_kind: mediaKind });
      if (error) {
        if (mediaPath) await state.sb.storage.from("chat-media").remove([mediaPath]);
        showToast(error.message?.includes("rate") ? "Slow down a sec — let the room catch up." : "That message couldn’t be sent. Try again.");
        return false;
      }
      const row = Array.isArray(data) ? data[0] : data;
      if (row) upsertLiveMessage(row);
    } else {
      let mediaDataUrl = null;
      if (file) {
        try { mediaDataUrl = await readFileAsDataUrl(file); }
        catch { showToast("That file couldn’t be opened."); return false; }
      }
      const row = { id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, room_id: state.activeRoomId, user_id: "guest", display_name: state.user.display_name, body: text, is_spoiler: state.spoiler, media_data_url: mediaDataUrl, media_kind: mediaKind, created_at: new Date().toISOString(), reactions: {} };
      (state.messages[state.activeRoomId] ||= []).push(row);
      saveLocal();
      renderMessages(true);
    }
    clearPendingAttachment();
    state.spoiler = false;
    els.spoilerToggle.setAttribute("aria-pressed", "false");
    return true;
  }

  function copyText(text, successMessage) {
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(() => showToast(successMessage)).catch(() => showToast(text));
    else showToast(text);
  }

  async function createRoom(form) {
    const name = $("#createRoomName").value.trim();
    const description = $("#createRoomDescription").value.trim();
    const topic = $("#createRoomTopic").value.trim();
    const visibility = $("#createRoomVisibility").value;
    if (name.length < 3) { $("#createRoomName").focus(); return; }
    if (topic.length < 2 || topic.length > 48) { $("#createRoomTopic").focus(); showToast("Add a topic between 2 and 48 characters."); return; }
    if (state.mode === "live" && state.sb) {
      const { data, error } = await state.sb.rpc("create_room", { p_name: name, p_description: description, p_topic: topic, p_visibility: visibility });
      if (error) { showToast(error.message?.includes("host") ? "You’ve reached the five group limit." : "Couldn’t create that group. Check the name and try again."); return; }
      const result = Array.isArray(data) ? data[0] : data;
      if (!result?.id) { showToast("The room couldn’t be created. Try again."); return; }
      if (result.invite_code) state.roomInvites[result.id] = result.invite_code;
      await loadLiveRooms();
      $("#createRoomForm").reset();
      els.createModal.classList.add("hidden");
      await setActiveRoom(result.id);
      if (result.invite_code) showToast("Private room created. Use Share to invite your people.");
      else showToast("Your new room is open ✦");
      return;
    }
    const id = `local-room-${Date.now()}`;
    const room = { id, slug: `room-${Date.now()}`, name, emoji: emojiFor(topic, ""), topic, visibility, description: description || "A little space for the things you love.", online: 1, color: palettes[Math.abs(hash(name)) % palettes.length], isCustom: true, isMember: true };
    state.rooms.push(room);
    if (visibility === "private") state.roomInvites[id] = `club-${Math.random().toString(36).slice(2, 9)}`;
    state.messages[id] = [];
    saveLocal();
    $("#createRoomForm").reset();
    els.createModal.classList.add("hidden");
    await setActiveRoom(id);
    showToast(visibility === "private" ? "Private room created. Use Share to copy an invite link." : "Your new room is open ✦");
  }

  async function joinByInvite(value) {
    const clean = value.trim();
    if (!clean) return;
    let publicRoomKey = "";
    let inviteCode = clean;
    try {
      const url = new URL(clean);
      publicRoomKey = url.searchParams.get("room") || "";
      inviteCode = url.searchParams.get("invite") || clean;
    } catch { /* plain room ID, slug, or private invite code */ }

    const publicRoom = publicRoomKey
      ? state.rooms.find(item => String(item.id) === publicRoomKey || item.slug === publicRoomKey)
      : state.rooms.find(item => (String(item.id) === clean || item.slug === clean) && item.visibility === "public");
    if (publicRoom && publicRoom.visibility === "public") {
      if (state.mode === "live" && state.sb && !publicRoom.isMain && !publicRoom.isMember) {
        const { error } = await state.sb.rpc("join_public_room", { p_room_id: publicRoom.id });
        if (error) { $("#inviteError").textContent = "That public group couldn’t be joined. Try again."; return; }
      }
      publicRoom.isMember = true;
      $("#inviteForm").reset();
      els.inviteModal.classList.add("hidden");
      await setActiveRoom(publicRoom.id);
      showToast("You’re in. Welcome to the group ✦");
      return;
    }

    if (state.mode === "live" && state.sb) {
      const { data, error } = await state.sb.rpc("join_private_room", { p_invite_code: inviteCode });
      if (error || !data) { $("#inviteError").textContent = "That invite is expired or not valid."; return; }
      const roomId = Array.isArray(data) ? data[0]?.room_id || data[0]?.id : data.room_id || data.id || data;
      await loadLiveRooms();
      const room = state.rooms.find(item => String(item.id) === String(roomId));
      if (room) { room.isMember = true; $("#inviteForm").reset(); els.inviteModal.classList.add("hidden"); await setActiveRoom(room.id); }
      showToast("You’re in. Welcome to the group ✦");
      return;
    }

    const privateRoom = state.rooms.find(item => item.visibility === "private" && state.roomInvites[item.id] === inviteCode);
    if (!privateRoom) { $("#inviteError").textContent = "That group link, ID, or invite code isn’t valid here."; return; }
    privateRoom.isMember = true;
    $("#inviteForm").reset();
    els.inviteModal.classList.add("hidden");
    await setActiveRoom(privateRoom.id);
  }

  function handleMessageClick(event) {
    const reveal = event.target.closest("[data-reveal]");
    if (reveal) {
      const message = activeMessages().find(row => String(row.id) === reveal.dataset.reveal);
      if (message) { message.revealed = true; renderMessages(false); }
      return;
    }
    const reaction = event.target.closest("[data-reaction], [data-quick-reaction]");
    if (reaction) {
      const messageId = reaction.dataset.message;
      const emoji = reaction.dataset.reaction || reaction.dataset.quickReaction;
      const message = activeMessages().find(row => String(row.id) === messageId);
      if (!message) return;
      if (state.mode === "live" && state.sb) {
        reaction.disabled = true;
        state.sb.rpc("toggle_message_reaction", { p_message_id: messageId, p_emoji: emoji }).then(({ data, error }) => {
          if (error) { showToast("That reaction couldn’t be saved. Try again."); return; }
          message.reactions = data || {};
          renderMessages(false);
        }).finally(() => { if (reaction.isConnected) reaction.disabled = false; });
        return;
      }
      message.reactions ||= {};
      message.reactions[emoji] = (message.reactions[emoji] || 0) + 1;
      saveLocal();
      renderMessages(false);
      return;
    }
    const report = event.target.closest("[data-report]");
    if (report) {
      if (state.mode === "live" && state.sb) state.sb.rpc("report_message", { p_message_id: report.dataset.report, p_reason: "Community report" }).then(({ error }) => showToast(error ? "Couldn’t send report." : "Thanks — a moderator will take a look."));
      else showToast("Thanks — a moderator will take a look.");
    }
  }

  function render() { renderRoomHeader(); renderMessages(); }

  function initLocalState() {
    const saved = localState();
    if (Array.isArray(saved.customRooms)) {
      const knownRooms = new Set(state.rooms.map(room => String(room.id)));
      state.rooms.push(...saved.customRooms.filter(room => !knownRooms.has(String(room.id))));
    }
    if (saved.messages && typeof saved.messages === "object") state.messages = saved.messages;
    if (saved.roomInvites && typeof saved.roomInvites === "object") state.roomInvites = saved.roomInvites;
    for (const [roomId, rows] of Object.entries(state.messages)) state.messages[roomId] = rows.filter(row => Date.now() - new Date(row.created_at).getTime() < TWELVE_HOURS);
    for (const [roomId, rows] of Object.entries(seedMessages)) if (!state.messages[roomId]) state.messages[roomId] = clone(rows);
    setModeBadge("PREVIEW MODE", "preview");
    if (saved.displayName) {
      setUser(saved.displayName, "guest");
      els.nameModal.classList.add("hidden");
    }
  }

  function bindEvents() {
    document.body.addEventListener("click", event => {
      if (!event.target.closest("#emojiPicker") && !event.target.closest("#emojiButton")) els.emojiPicker.classList.add("hidden");
      const roomButton = event.target.closest("[data-room]");
      if (roomButton) { setActiveRoom(roomButton.dataset.room); return; }
      const close = event.target.closest("[data-close]");
      if (close) { document.getElementById(close.dataset.close).classList.add("hidden"); return; }
      const copyId = event.target.closest("[data-copy-room-id]");
      if (copyId) copyText(copyId.dataset.copyRoomId, `Group ID copied: ${copyId.dataset.copyRoomId}`);
    });
    els.messages.addEventListener("click", handleMessageClick);
    document.querySelectorAll(".nav-item").forEach(button => button.addEventListener("click", () => button.dataset.view === "live" ? setActiveRoom(state.rooms.find(room => room.id === "global")?.id || state.activeRoomId) : openDirectory()));
    els.nameSuggestions.addEventListener("click", event => { const pick = event.target.closest("[data-name]"); if (!pick) return; els.nameInput.value = pick.dataset.name; document.querySelectorAll(".name-pick").forEach(button => button.classList.toggle("selected", button === pick)); });
    $("#refreshNames").addEventListener("click", renderNameSuggestions);
    $("#nameForm").addEventListener("submit", event => { event.preventDefault(); claimName(els.nameInput.value || state.nameChoices[0]); });
    $("#nameInput").addEventListener("input", () => { els.nameError.textContent = ""; document.querySelectorAll(".name-pick").forEach(button => button.classList.remove("selected")); });
    $("#messageForm").addEventListener("submit", async event => {
      event.preventDefault();
      const sent = await sendMessage(els.messageInput.value);
      if (!sent) return;
      els.messageInput.value = "";
      els.messageInput.style.height = "auto";
      els.charCount.textContent = "0/500";
      els.messageInput.focus();
    });
    els.messageInput.addEventListener("input", () => {
      els.charCount.textContent = `${els.messageInput.value.length}/500`;
      els.messageInput.style.height = "auto";
      els.messageInput.style.height = `${Math.min(els.messageInput.scrollHeight, 150)}px`;
    });
    els.messageInput.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); $("#messageForm").requestSubmit(); }
    });
    els.spoilerToggle.addEventListener("click", () => { state.spoiler = !state.spoiler; els.spoilerToggle.setAttribute("aria-pressed", String(state.spoiler)); });
    $("#emojiButton").addEventListener("click", () => { els.emojiPicker.classList.toggle("hidden"); });
    els.emojiPicker.addEventListener("click", event => {
      const choice = event.target.closest("[data-emoji]");
      if (!choice) return;
      const start = els.messageInput.selectionStart;
      els.messageInput.setRangeText(choice.dataset.emoji, start, els.messageInput.selectionEnd, "end");
      els.messageInput.dispatchEvent(new Event("input", { bubbles: true }));
      els.messageInput.focus();
      els.emojiPicker.classList.add("hidden");
    });
    $("#attachButton").addEventListener("click", () => els.attachInput.click());
    $("#gifButton").addEventListener("click", () => els.gifInput.click());
    els.attachInput.addEventListener("change", () => selectAttachment(els.attachInput.files?.[0], "image"));
    els.gifInput.addEventListener("change", () => selectAttachment(els.gifInput.files?.[0], "gif"));
    $("#clearAttachment").addEventListener("click", clearPendingAttachment);
    $("#addRoom").addEventListener("click", () => els.createModal.classList.remove("hidden"));
    $("#directoryCreate").addEventListener("click", () => els.createModal.classList.remove("hidden"));
    $("#exploreRooms").addEventListener("click", openDirectory);
    $("#joinGroup").addEventListener("click", () => { $("#inviteError").textContent = ""; els.inviteModal.classList.remove("hidden"); $("#inviteInput").focus(); });
    $("#createRoomForm").addEventListener("submit", event => { event.preventDefault(); createRoom(event.currentTarget); });
    $("#shareRoom").addEventListener("click", async () => {
      const room = currentRoom();
      let invite = state.roomInvites[room.id];
      if (room.visibility === "private" && !invite && state.mode === "live" && state.sb) {
        const { data, error } = await state.sb.rpc("create_room_invite", { p_room_id: room.id });
        if (error || !data) { showToast("Couldn’t create an invite link. Try again."); return; }
        invite = data;
        state.roomInvites[room.id] = invite;
      }
      if (room.visibility === "private" && !invite) { showToast("Create a new private invite link and try again."); return; }
      const url = new URL(window.location.href);
      url.search = "";
      if (room.visibility === "private" && invite) url.searchParams.set("invite", invite);
      else url.searchParams.set("room", room.id);
      copyText(url.toString(), room.visibility === "private" ? "Private group link copied ✦" : "Group link copied ✦");
    });
    $("#profileButton").addEventListener("click", () => { renderNameSuggestions(); els.nameModal.classList.remove("hidden"); });
    $("#inviteForm").addEventListener("submit", event => { event.preventDefault(); joinByInvite($("#inviteInput").value); });
    $("#mobileMenu").addEventListener("click", () => { els.sidebar.classList.add("is-open"); els.mobileScrim.classList.add("is-open"); });
    els.mobileScrim.addEventListener("click", closeSidebar);
    $("#roomSearch").addEventListener("input", renderDirectory);
    $("#categoryPills").addEventListener("click", event => { const button = event.target.closest("[data-category]"); if (!button) return; state.groupFilter = button.dataset.category; document.querySelectorAll(".filter-tab").forEach(pill => pill.classList.toggle("selected", pill === button)); renderDirectory(); });
    els.messages.addEventListener("scroll", () => {
      if (els.messages.scrollHeight - els.messages.scrollTop - els.messages.clientHeight < 40) $("#newMessagePill").classList.add("hidden");
      if (els.messages.scrollTop < 34) loadOlderMessages();
    });
  }

  async function boot() {
    renderNameSuggestions();
    initLocalState();
    render();
    bindEvents();
    const connected = await initSupabase();
    if (!connected) {
      if (!state.user) els.nameModal.classList.remove("hidden");
      render();
    } else if (state.user?.display_name) {
      await setActiveRoom(state.activeRoomId);
    } else {
      await renderNameSuggestions();
      els.nameModal.classList.remove("hidden");
    }
    const params = new URLSearchParams(window.location.search);
    if (params.has("invite") && state.user?.display_name) { els.inviteModal.classList.remove("hidden"); $("#inviteInput").value = window.location.href; }
    if (params.has("room") && state.user?.display_name) {
      const roomKey = params.get("room");
      const room = state.rooms.find(item => String(item.id) === roomKey || item.slug === roomKey);
      if (room?.visibility === "public") setActiveRoom(room.id);
      else if (roomKey) { els.inviteModal.classList.remove("hidden"); $("#inviteInput").value = roomKey; }
    }
    setInterval(() => {
      for (const [roomId, rows] of Object.entries(state.messages)) state.messages[roomId] = rows.filter(row => Date.now() - new Date(row.created_at).getTime() < TWELVE_HOURS);
      cleanupExpiredMediaUrls();
      if (state.mode === "demo") saveLocal();
      if (!state.showInfo) renderMessages(false);
    }, 60_000);
  }

  boot();
})();
