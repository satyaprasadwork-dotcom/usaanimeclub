(() => {
  "use strict";

  const GLOBAL_HISTORY_MS = 12 * 60 * 60 * 1000;
  const GROUP_HISTORY_MS = 24 * 60 * 60 * 1000;
  let connectionStep = "idle";
  const palettes = ["#ffd6da", "#d6ebff", "#d9f5ea", "#ffe9c9", "#eadbff", "#d4f3f4"];
  // New Unicode emoji take time to reach system fonts; omit these recent additions from the picker until devices render them reliably.
  const unavailableEmojiCodePoints = new Set([
    0x1FAE9, 0x1FAC6, 0x1FABE, 0x1FADC, 0x1FA89, 0x1FA8F, 0x1FADF,
    0x1FAEA, 0x1FAEF, 0x1FAC8, 0x1FACD, 0x1F6D8, 0x1FA8A, 0x1FA8E,
    0x1F6D9, 0x1FA8B, 0x1FA8C, 0x1FA8D, 0x1FACC, 0x1FADD, 0x1FAEB, 0x1FAF9, 0x1FAFA
  ]);

  const state = {
    rooms: [],
    messages: {},
    user: null,
    chat: null,
    activeRoomId: null,
    activeChannels: [],
    showInfo: false,
    replyTo: null,
    reactionTarget: null,
    livePollTimer: null,
    livePollInFlight: false,
    reconnectTimer: null,
    reconnectAttempts: 0,
    connecting: false,
    emojiCategory: "All",
    emojiFiltered: [],
    emojiShown: 0,
    emojiHasMore: false,
    emojiDataPromise: null,
    emojiCaretStart: 0,
    emojiCaretEnd: 0,
    groupFilter: "All",
    nameChoices: [],
    nameModalMode: "join",
    nameConflictMessage: "",
    nameSuggestionRequest: 0,
    roomInvites: {},
    directoryInvitePreview: null,
    directoryInvitePreviewTimer: null,
    directoryInvitePreviewRequest: 0,
    history: {},
    loadingOlder: false,
    toastTimer: null,
    pendingFile: null,
    pendingObjectUrl: null,
    mediaUrls: new Map(),
    mediaRequests: new Map(),
    loading: false,
    connectionAlertShown: false,
    startupComplete: false,
    housekeepingTimer: null
  };
  const modalReturnFocus = new WeakMap();

  const $ = selector => document.querySelector(selector);
  const els = {
    roomList: $("#roomList"), messages: $("#messages"), roomTitle: $("#roomTitle"), roomDescription: $("#roomDescription"), roomEmoji: $("#roomEmoji"),
    roomEyebrow: $("#roomEyebrow"), crumbRoom: $("#crumbRoom"), roomPrivacy: $("#roomPrivacy"), heroOnline: $("#heroOnline"), topOnline: $("#topOnline"), expireNote: $("#expireNote"),
    suggestedRooms: $("#suggestedRooms"), roomGrid: $("#roomGrid"), chatView: $("#chatView"), directoryView: $("#directoryView"), messageInput: $("#messageInput"), charCount: $("#charCount"),
    nameModal: $("#nameModal"), nameSuggestions: $("#nameSuggestions"), nameInput: $("#nameInput"), nameError: $("#nameError"), cancelName: $("#cancelName"), nameSubmit: $("#nameSubmit"), nameTitle: $("#nameTitle"), namePrompt: $("#namePrompt"), toast: $("#toast"),
    createModal: $("#createModal"), inviteModal: $("#inviteModal"), sidebar: $("#sidebar"), mobileScrim: $("#mobileScrim"),
    attachInput: $("#attachInput"), gifInput: $("#gifInput"), attachmentPreview: $("#attachmentPreview"), attachmentThumb: $("#attachmentThumb"), attachmentLabel: $("#attachmentLabel"),
    replyPreview: $("#replyPreview"), replyPreviewText: $("#replyPreviewText"), emojiPicker: $("#emojiPicker"), emojiSearch: $("#emojiSearch"), emojiCategories: $("#emojiCategories"), emojiGrid: $("#emojiGrid"), emojiCount: $("#emojiCount")
  };

  function escapeHtml(value) { return String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]); }
  function formatTime(value) { return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(value)); }
  function currentRoom() { return state.rooms.find(room => String(room.id) === String(state.activeRoomId)) || null; }
  function isGlobalRoom(room) { return !room || room.isMain || String(room.id) === "global"; }
  function messageRetentionHours(room = currentRoom()) { return isGlobalRoom(room) ? 12 : 24; }
  function roomExpiryLabel(room) {
    const expiry = Number(room?.expires_at);
    if (!Number.isFinite(expiry) || expiry <= 0) return "Group expires 24 hours after creation";
    const minutesLeft = Math.max(0, Math.ceil((expiry * 1000 - Date.now()) / 60000));
    if (!minutesLeft) return "Expiring";
    const hours = Math.floor(minutesLeft / 60);
    const minutes = minutesLeft % 60;
    return hours ? `Expires in ${hours}h ${minutes}m` : `Expires in ${minutes}m`;
  }
  function roomHasExpired(room, now = Date.now()) {
    const expiry = Number(room?.expires_at);
    return !isGlobalRoom(room) && Number.isFinite(expiry) && expiry > 0 && expiry * 1000 <= now;
  }
  function messageRetentionMs(roomId = state.activeRoomId) {
    const room = state.rooms.find(item => String(item.id) === String(roomId)) || null;
    return isGlobalRoom(room) ? GLOBAL_HISTORY_MS : GROUP_HISTORY_MS;
  }
  function messageHistoryHeading(room = currentRoom()) { return `THE LAST ${messageRetentionHours(room)} HOURS`; }

  document.body.appendChild(els.emojiPicker);

  function syncRoomUrl(room) {
    const url = new URL(window.location.href);
    const routeKeys = ["room", "group", "group_id", "invite", "invite_code", "code"];
    routeKeys.forEach(key => url.searchParams.delete(key));

    const hashParams = new URLSearchParams(url.hash.replace(/^#\??/, ""));
    routeKeys.forEach(key => hashParams.delete(key));
    if (url.hash.startsWith("#?") || url.hash.includes("=")) {
      const hashQuery = hashParams.toString();
      url.hash = hashQuery ? `?${hashQuery}` : "";
    }

    if (!room.isMain && room.slug !== "global" && String(room.id) !== "global") {
      if (room.visibility === "public") {
        url.searchParams.set("room", String(room.id));
      } else {
        const invite = state.roomInvites[room.id];
        if (invite) url.searchParams.set("invite", invite);
      }
    }

    const next = `${url.pathname}${url.search}${url.hash}`;
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (next !== current) window.history.replaceState(window.history.state, "", next);
  }
  function activeMessages() { return (state.messages[state.activeRoomId] || []).filter(message => Date.now() - new Date(message.created_at).getTime() < messageRetentionMs(message.room_id || state.activeRoomId)); }
  function openModal(modal, focusSelector) {
    if (!modal) return;
    if (modal.classList.contains("hidden")) modalReturnFocus.set(modal, document.activeElement);
    modal.classList.remove("hidden");
    const first = focusSelector ? modal.querySelector(focusSelector) : getModalFocusables(modal)[0];
    first?.focus();
  }
  function closeModal(modal) {
    if (!modal) return;
    modal.classList.add("hidden");
    const returnTarget = modalReturnFocus.get(modal);
    modalReturnFocus.delete(modal);
    if (returnTarget?.isConnected) returnTarget.focus();
  }
  function getModalFocusables(modal) {
    return [...modal.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')]
      .filter(element => !element.closest(".hidden") && element.getClientRects().length > 0);
  }
  function trapModalFocus(event) {
    const modal = document.querySelector(".modal-backdrop:not(.hidden)");
    if (!modal) return;
    if (event.key === "Escape") {
      if (modal.id === "nameModal" && !state.user?.display_name) {
        event.preventDefault();
        return;
      }
      event.preventDefault();
      if (modal.id === "nameModal") cancelNameDialog();
      else closeModal(modal);
      return;
    }
    if (event.key !== "Tab") return;
    const focusables = getModalFocusables(modal);
    if (!focusables.length) {
      event.preventDefault();
      modal.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && (document.activeElement === first || !modal.contains(document.activeElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !modal.contains(document.activeElement))) {
      event.preventDefault();
      first.focus();
    }
  }
  function showToast(message) {
    els.toast.textContent = message;
    els.toast.classList.add("show");
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => els.toast.classList.remove("show"), 2600);
  }
  function showConnectionState(title, detail, retry = false) {
    els.messages.innerHTML = `<div class="service-state" role="status"><span class="service-state-mark">!</span><div><strong>${escapeHtml(title)}</strong><p>${escapeHtml(detail)}</p>${retry ? '<button class="service-retry" type="button" data-retry-chat>Try again</button>' : ""}</div></div>`;
    disableChatControls();
  }
  function disableChatControls() {
    document.querySelectorAll("#messageForm button, #messageInput, #addRoom, #directoryCreate, #joinGroup, #shareRoom, #profileButton").forEach(control => { control.disabled = true; });
  }
  function enableChatControls() {
    document.querySelectorAll("#messageForm button, #messageInput, #addRoom, #directoryCreate, #joinGroup, #shareRoom, #profileButton").forEach(control => { control.disabled = false; });
  }
  function paintNameSuggestions() {
    els.nameSuggestions.innerHTML = state.nameChoices.map(name => `<button class="name-pick" type="button" data-name="${escapeHtml(name)}">${escapeHtml(name)}</button>`).join("");
  }
  function localNameSuggestions() {
    const bases = ["Sora", "Hoshi", "Mochi", "Neko", "Kitsune", "Yuki", "Sakura", "Ramen", "Onigiri", "Kumo", "Aki", "Tenshi"];
    const names = new Set();
    while (names.size < 3) {
      const base = bases[Math.floor(Math.random() * bases.length)];
      names.add(`${base}-${Math.floor(1000 + Math.random() * 9000)}`);
    }
    return [...names];
  }
  async function renderNameSuggestions(preserveCurrentName = false) {
    if (!state.chat) return;
    if (!preserveCurrentName) els.nameInput.value = "";
    const requestId = ++state.nameSuggestionRequest;
    state.nameChoices = localNameSuggestions();
    paintNameSuggestions();
    els.nameError.textContent = "Suggestions are loading. You can enter your own name now.";
    const { data, error } = await state.chat.rpc("suggest_display_names");
    if (requestId !== state.nameSuggestionRequest) return;
    const serverNames = Array.isArray(data) ? data.filter(name => typeof name === "string" && name.trim()) : [];
    if (!error && serverNames.length) {
      state.nameChoices = serverNames;
      paintNameSuggestions();
      els.nameError.textContent = "";
      return;
    }
    els.nameError.textContent = "Server suggestions are unavailable. You can use these names or enter your own.";
  }
  function setNameDialogMode(mode = "join") {
    const editing = mode === "edit" && Boolean(state.user?.display_name);
    state.nameModalMode = editing ? "edit" : "join";
    els.cancelName.classList.toggle("hidden", !editing);
    els.nameSubmit.textContent = editing ? "Save name" : "Join chat";
    els.nameTitle.textContent = editing ? "Change your chat name" : "Choose a chat name";
    els.namePrompt.textContent = editing ? "Update your name, or cancel to keep the current one." : "Pick a suggestion or use a name of your own.";
    els.nameInput.value = editing ? state.user.display_name : "";
    return editing;
  }
  function openNameDialog(mode = "join", suggestionsReady = false) {
    const editing = setNameDialogMode(mode);
    if (!suggestionsReady) void renderNameSuggestions(editing);
    openModal(els.nameModal, "#nameInput");
  }
  function cancelNameDialog() {
    if (!state.user?.display_name) return;
    state.nameSuggestionRequest += 1;
    setNameDialogMode("join");
    closeModal(els.nameModal);
  }
  function setUser(name, id) {
    state.user = { id, display_name: name, color: palettes[Math.abs(hash(name)) % palettes.length] };
    $("#profileName").textContent = name;
    $("#profileAvatar").textContent = name.trim().charAt(0).toUpperCase() || "?";
    $("#profileAvatar").style.background = state.user.color;
  }
  function hash(value) { let result = 0; for (const char of String(value)) result = ((result << 5) - result + char.charCodeAt(0)) | 0; return result; }

  function renderRoomList() {
    const visible = state.rooms.filter(room => room.id !== "global" && !room.isMain && room.isMember && !roomHasExpired(room)).slice(0, 9);
    els.roomList.innerHTML = visible.length
      ? visible.map(room => `<button class="room-item ${String(room.id) === String(state.activeRoomId) ? "is-active" : ""}" type="button" data-room="${escapeHtml(room.id)}"><span class="room-item-icon" style="--room-color:${escapeHtml(room.color || "#e8e2ff")}">${escapeHtml(room.name.trim().charAt(0).toUpperCase())}</span><span class="room-item-name">${escapeHtml(room.name)}</span>${room.visibility === "private" ? `<span class="room-item-lock" aria-label="Private">●</span>` : ""}</button>`).join("")
      : `<div class="room-list-empty">Your joined groups show up here.</div>`;
  }

  function renderRoomHeader() {
    const room = currentRoom();
    if (!room) {
      els.roomTitle.textContent = "Global Chat";
      els.roomDescription.textContent = "Connect to join the live conversation.";
      els.roomEmoji.textContent = "#";
      els.roomEyebrow.textContent = "GLOBAL CHAT";
      els.crumbRoom.textContent = "Global Chat";
      els.heroOnline.textContent = "0";
      els.topOnline.textContent = "0";
      if (els.expireNote) els.expireNote.textContent = "Messages disappear after 12 hours";
      renderRoomList();
      renderSuggestedRooms();
      return;
    }
    els.roomTitle.textContent = room.name;
    els.roomDescription.textContent = room.description || "A little space for the things you love.";
    els.roomEmoji.textContent = room.isMain || room.id === "global" ? "#" : (room.name.trim().charAt(0).toUpperCase() || "#");
    els.roomEmoji.style.setProperty("--room-color", room.color || "#ffe1ed");
    els.crumbRoom.textContent = room.name;
    els.roomEyebrow.textContent = room.isMain || room.id === "global" ? "GLOBAL CHAT" : (room.topic || "GROUP CHAT").toUpperCase();
    const online = room.online ?? 0;
    els.heroOnline.textContent = online;
    els.topOnline.textContent = online;
    els.roomPrivacy.textContent = room.visibility === "private" ? "Private" : "Public";
    if (els.expireNote) els.expireNote.textContent = isGlobalRoom(room)
      ? "Messages disappear after 12 hours"
      : "This group and its content expire 24 hours after creation";
    renderRoomList();
    renderSuggestedRooms();
  }

  function renderMessage(message) {
    const name = message.display_name || message.profile?.display_name || "Anime fan";
    const color = message.avatar_color || palettes[Math.abs(hash(name)) % palettes.length];
    let content;
    if (message.is_spoiler && !message.revealed) {
      content = `<div class="spoiler-card"><strong>Spoiler hidden</strong><button type="button" data-reveal="${escapeHtml(message.id)}">Show</button></div>`;
    } else {
      const safeBody = escapeHtml(message.body || "").replace(/\n/g, "<br>").replace(/(@[\w-]+)/g, '<span class="mention">$1</span>');
      const media = message.media_path
        ? `<figure class="message-media ${message.media_kind === "gif" ? "is-gif" : ""}"><img data-media-path="${escapeHtml(message.media_path)}" alt="${message.media_kind === "gif" ? "Shared GIF" : "Shared image"}" loading="lazy" /></figure>`
        : "";
      content = `${safeBody ? `<div class="message-body ${message.is_spoiler ? "spoiler-reveal" : ""}">${safeBody}</div>` : ""}${media}`;
    }
    const badge = message.badge ? `<span class="message-badge">${escapeHtml(message.badge)}</span>` : "";
    const reactionButtons = renderReactionButtons(message);
    const ownMessage = message.user_id && state.user && String(message.user_id) === String(state.user.id);
    const reply = message.reply_to ? `<button class="message-quote" type="button" data-quote-message="${escapeHtml(message.reply_to.id)}"><strong>↩ ${escapeHtml(message.reply_to.display_name || "Anime fan")}</strong><span>${escapeHtml(message.reply_to.is_spoiler ? "Spoiler message" : message.reply_to.body || (message.reply_to.media_kind ? "Shared media" : ""))}</span></button>` : "";
    return `<article class="chat-message ${ownMessage ? "from-me" : ""}" data-message-row="${escapeHtml(message.id)}"><span class="message-avatar" style="--avatar-bg:${escapeHtml(color)}">${escapeHtml(name.trim().charAt(0).toUpperCase() || "•")}</span><div class="message-main"><div class="message-head"><strong class="message-name">${escapeHtml(name)}</strong>${badge}<time class="message-time" datetime="${escapeHtml(message.created_at)}">${formatTime(message.created_at)}</time></div><div class="message-content-row"><div class="message-bubble">${reply}${content}</div><div class="message-actions"><button class="message-action" type="button" aria-label="Reply to message" data-reply="${escapeHtml(message.id)}">↩</button><button class="message-action" type="button" aria-label="Copy message" data-copy-message="${escapeHtml(message.id)}">⧉</button><button class="message-action" type="button" aria-label="Choose reaction" data-open-reactions="${escapeHtml(message.id)}">☺</button><button class="message-action" type="button" aria-label="React with a heart" data-quick-reaction="❤️" data-message="${escapeHtml(message.id)}">♡</button><button class="message-action" type="button" aria-label="Report message" data-report="${escapeHtml(message.id)}">···</button></div></div>${reactionButtons ? `<div class="message-reactions">${reactionButtons}</div>` : ""}</div></article>`;
  }

  function renderReactionButtons(message) {
    return Object.entries(message.reactions || {}).map(([emoji, count]) => `<button class="reaction" type="button" data-reaction="${escapeHtml(emoji)}" data-message="${escapeHtml(message.id)}">${escapeHtml(emoji)} <span>${count}</span></button>`).join("");
  }

  function updateMessageReactions(message) {
    const row = Array.from(els.messages.querySelectorAll("[data-message-row]"))
      .find(element => element.dataset.messageRow === String(message.id));
    if (!row) return false;
    const html = renderReactionButtons(message);
    let strip = row.querySelector(".message-reactions");
    if (!html) {
      strip?.remove();
      return true;
    }
    if (!strip) {
      strip = document.createElement("div");
      strip.className = "message-reactions";
      row.querySelector(".message-main")?.appendChild(strip);
    }
    strip.innerHTML = html;
    return true;
  }

  function appendMessageToView(message) {
    if (String(message.room_id) !== String(state.activeRoomId) || state.showInfo) return;
    const container = els.messages;
    const nearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 80;
    const wasEmpty = Boolean(container.querySelector(".empty-chat, .service-state"));
    if (wasEmpty) {
      container.innerHTML = `<div class="day-divider"><span>${messageHistoryHeading()}</span></div>${renderMessage(message)}`;
    } else {
      if (!container.querySelector(".day-divider")) {
        container.insertAdjacentHTML("afterbegin", '<div class="day-divider"><span>${messageHistoryHeading()}</span></div>');
      }
      container.insertAdjacentHTML("beforeend", renderMessage(message));
    }
    const rows = container.querySelectorAll("[data-message-row]");
    if (rows.length > 100) rows[0].remove();
    hydrateMediaImages();
    if (nearBottom || wasEmpty) requestAnimationFrame(() => { container.scrollTop = container.scrollHeight; });
  }

  function renderRoomInfo() {
    const room = currentRoom();
    const groupId = room.id === "global" || room.isMain ? "" : `<button class="copy-room-id" type="button" data-copy-room-id="${escapeHtml(room.id)}">Copy group ID <span>↗</span></button>`;
    const retention = isGlobalRoom(room)
      ? "Messages and attachments disappear after 12 hours."
      : "This group, its messages, and its attachments expire 24 hours after creation.";
    return `<div class="room-info-panel"><span class="room-info-emoji">${escapeHtml(room.emoji || "#")}</span><h2>${escapeHtml(room.name)}</h2><p>${escapeHtml(room.description || "A welcoming space for fans.")}</p><div class="room-info-tags"><span>${escapeHtml(room.topic || "Anime")}</span><span>${room.visibility === "private" ? "Invite only" : "Open to everyone"}</span></div>${groupId}<div class="room-info-retention"><strong>${retention}</strong></div></div>`;
  }

  function renderMessages(scrollToBottom = true) {
    if (!state.chat) {
      els.messages.innerHTML = `<div class="service-state" role="status"><span class="service-state-mark">•</span><div><strong>Connecting to Global Chat</strong><p>Live messages will appear here when the chat service is available.</p></div></div>`;
      return;
    }
    if (state.showInfo) {
      els.messages.innerHTML = renderRoomInfo();
      return;
    }
    const roomId = state.activeRoomId;
    const rows = activeMessages().slice(-100);
    if (!rows.length) {
      els.messages.innerHTML = `<div class="empty-chat"><div>✧</div><h3>It’s a little quiet in here.</h3><p>Be the first to say hi and make the room feel like home.</p></div>`;
    } else {
      els.messages.innerHTML = `<div class="day-divider"><span>${messageHistoryHeading()}</span></div>${rows.map(renderMessage).join("")}`;
      hydrateMediaImages();
    }
    if (scrollToBottom) requestAnimationFrame(() => {
      if (String(state.activeRoomId) !== String(roomId)) return;
      els.messages.scrollTop = els.messages.scrollHeight;
      const history = state.history[roomId];
      if (history) history.positioned = true;
    });
  }

  function renderSuggestedRooms() {
    const choices = state.rooms.filter(room => room.id !== state.activeRoomId && room.id !== "global" && room.visibility === "public" && !roomHasExpired(room)).slice(0, 3);
    els.suggestedRooms.innerHTML = choices.length
      ? choices.map(room => `<button class="suggestion-room" type="button" data-room="${escapeHtml(room.id)}"><span class="suggestion-art" style="--room-color:${escapeHtml(room.color || "#e8e2ff")}">${escapeHtml(room.name.trim().charAt(0).toUpperCase())}</span><span class="suggestion-copy"><strong>${escapeHtml(room.name)}</strong><small>${escapeHtml(room.topic || "Anime")} · Public group</small></span><span class="suggestion-live">↗</span></button>`).join("")
      : `<div class="suggestions-empty">No public groups yet. Create one and start the conversation.</div>`;
  }

  function renderDirectory() {
    const rawQuery = $("#roomSearch").value.trim();
    const query = rawQuery.toLowerCase();
    const reference = parseGroupReference(rawQuery);
    const invitePreview = reference?.kind === "invite" && state.directoryInvitePreview?.code === reference.value
      ? state.directoryInvitePreview
      : null;
    const roomKey = reference && (reference.kind === "room" || reference.kind === "raw")
      ? reference.value.toLowerCase()
      : invitePreview?.room?.id ? String(invitePreview.room.id).toLowerCase() : "";
    let rooms = state.rooms.filter(room => {
      if (room.id === "global" || room.isMain) return false;
      if (roomHasExpired(room)) return false;
      if (room.visibility === "private" && !room.isMember) return false;
      const matchesCategory = state.groupFilter === "All" || room.visibility === state.groupFilter.toLowerCase();
      const roomId = String(room.id).toLowerCase();
      const roomSlug = String(room.slug || "").toLowerCase();
      const matchesQuery = !query
        || `${room.name} ${room.description} ${room.topic} ${room.id} ${room.slug || ""}`.toLowerCase().includes(query)
        || Boolean(roomKey && (roomId === roomKey || roomSlug === roomKey));
      return matchesCategory && matchesQuery;
    });
    const previewRoom = invitePreview?.status === "ready" ? invitePreview.room : null;
    if (previewRoom && state.groupFilter !== "Public" && !rooms.some(room => String(room.id) === String(previewRoom.id))) {
      rooms.unshift({ ...previewRoom, isMember: false, isInvitePreview: true, inviteCode: rawQuery });
    }
    els.roomGrid.innerHTML = rooms.length ? rooms.map(room => {
      const isInvitePreview = Boolean(room.isInvitePreview);
      const isActive = String(room.id) === String(state.activeRoomId);
      const actionText = isInvitePreview ? "Join group ↗" : room.isMember ? (isActive ? "You’re here ✓" : "Open ↗") : "Join group ↗";
      const expiryText = roomExpiryLabel(room);
      const actionDescription = isInvitePreview ? `Join private group: ${room.name}` : room.isMember ? (isActive ? `Current group: ${room.name}` : `Open group: ${room.name}`) : `Join group: ${room.name}`;
      const actionLabel = `${actionDescription}. ${expiryText}.`;
      const cardTarget = isInvitePreview ? `data-card-invite="${escapeHtml(room.inviteCode)}"` : `data-card-room="${escapeHtml(room.id)}"`;
      return `<article class="room-card" role="button" tabindex="0" ${cardTarget} aria-label="${escapeHtml(actionLabel)}"><div class="room-card-top"><span class="room-card-art" style="--tile:${escapeHtml(room.color || "#f4e8ff")}">${escapeHtml(room.emoji || "✦")}</span><span class="room-card-count">${room.visibility === "private" ? "Private" : "Public"}</span></div><h3>${escapeHtml(room.name)}</h3><p>${escapeHtml(room.description || "Find your people and talk about the things you love.")}</p><div class="room-card-bottom"><span class="topic-chip">${escapeHtml(room.topic || "Anime")} · 24h group</span><span class="join-room-button" aria-hidden="true">${actionText}</span></div><small class="room-card-expiry">${expiryText}</small></article>`;
    }).join("") : invitePreview?.status === "loading"
      ? `<div class="empty-directory"><span>✦</span><strong>Looking up this invite…</strong><small>Checking for an available private group.</small></div>`
      : invitePreview?.status === "error"
        ? `<div class="empty-directory"><span>✦</span><strong>This invite isn’t available.</strong><small>It may have expired or reached its use limit.</small></div>`
        : invitePreview?.status === "ready" && state.groupFilter === "Public"
          ? `<div class="empty-directory"><span>✦</span><strong>This is a private group.</strong><small>Select All groups or Private to see the invite result.</small></div>`
          : query
            ? `<div class="empty-directory"><span>✦</span><strong>No groups found for that search.</strong><small>Try a group name, or use Join with link or ID.</small></div>`
            : state.groupFilter === "Private"
          ? `<div class="empty-directory"><span>✦</span><strong>No private groups yet.</strong><small>Private groups are invite-only. Join with a link or ID.</small></div>`
          : state.groupFilter === "Public"
            ? `<div class="empty-directory"><span>✦</span><strong>No public groups yet.</strong><small>Create a group and invite people who share your fandom.</small></div>`
            : `<div class="empty-directory"><span>✦</span><strong>No groups yet.</strong><small>Create a group or join with a link or ID.</small></div>`;
    const heading = $("#directoryHeading");
    if (heading) heading.textContent = `${state.groupFilter} groups`;
    const caption = $("#directoryCaption");
    if (caption) {
      caption.textContent = state.groupFilter === "Private"
        ? "Private groups are invite-only. Join with a valid invite link or code."
        : state.groupFilter === "Public"
          ? "Public groups can be joined by anyone."
          : "Public groups can be joined by anyone, and private groups require an invite.";
    }
  }

  function searchDirectory() {
    const reference = parseGroupReference($("#roomSearch").value.trim());
    const code = reference?.kind === "invite" ? reference.value : "";
    clearTimeout(state.directoryInvitePreviewTimer);
    const requestId = ++state.directoryInvitePreviewRequest;
    if (!code) {
      state.directoryInvitePreview = null;
      renderDirectory();
      return;
    }
    if (state.directoryInvitePreview?.code === code && state.directoryInvitePreview.status === "ready") {
      renderDirectory();
      return;
    }
    state.directoryInvitePreview = { code, status: "loading", room: null };
    renderDirectory();
    state.directoryInvitePreviewTimer = setTimeout(async () => {
      if (!state.chat) {
        if (requestId === state.directoryInvitePreviewRequest) {
          state.directoryInvitePreview = { code, status: "error" };
          renderDirectory();
        }
        return;
      }
      const { data, error } = await state.chat.rpc("preview_private_room", { p_invite_code: code });
      const latest = parseGroupReference($("#roomSearch").value.trim());
      if (requestId !== state.directoryInvitePreviewRequest || latest?.kind !== "invite" || latest.value !== code) return;
      state.directoryInvitePreview = error || !data?.id
        ? { code, status: "error" }
        : { code, status: "ready", room: data };
      renderDirectory();
    }, 300);
  }

  function expireLocalRooms() {
    const expired = state.rooms.filter(room => roomHasExpired(room));
    if (!expired.length) return;
    const activeExpired = expired.some(room => String(room.id) === String(state.activeRoomId));
    state.rooms = state.rooms.filter(room => !roomHasExpired(room));
    const global = state.rooms.find(room => isGlobalRoom(room));
    if (activeExpired && global) {
      showToast("This group expired. Returning to Global Chat.");
      if (!els.chatView.classList.contains("hidden")) {
        state.activeRoomId = global.id;
        syncRoomUrl(global);
        renderRoomHeader();
        renderMessages(false);
        void setActiveRoom(global.id);
      } else {
        if (state.livePollTimer) clearInterval(state.livePollTimer);
        state.livePollTimer = null;
        for (const channel of state.activeChannels) void state.chat?.removeChannel(channel);
        state.activeChannels = [];
        state.activeRoomId = global.id;
        syncRoomUrl(global);
        renderRoomHeader();
      }
    } else {
      renderRoomList();
      renderSuggestedRooms();
    }
    if (!els.directoryView.classList.contains("hidden")) renderDirectory();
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
    if (!state.user?.display_name) { openNameDialog("join"); return; }
    const room = state.rooms.find(item => String(item.id) === String(roomId));
    if (!room) return;
    if (room.visibility === "private" && !room.isMember) {
      showToast("This is a private group. Ask a friend for an invite link.");
      return;
    }
    if (state.chat && room.visibility === "public" && !room.isMember && !room.isMain) {
      const { error } = await state.chat.rpc("join_public_room", { p_room_id: room.id });
      if (error) { showToast("Couldn’t join this group. Try again."); return; }
      room.isMember = true;
    }
    if (state.livePollTimer) clearInterval(state.livePollTimer);
    state.livePollTimer = null;
    state.replyTo = null;
    renderReplyPreview();
    if (state.chat) {
      for (const channel of state.activeChannels) {
        try { await state.chat.removeChannel(channel); } catch { /* reconnect can recover */ }
      }
      state.activeChannels = [];
    }
    state.activeRoomId = room.id;
    syncRoomUrl(room);
    state.showInfo = false;
    els.chatView.classList.remove("hidden");
    els.directoryView.classList.add("hidden");
    const isGlobalRoom = room.isMain || String(room.id) === "global";
    document.querySelectorAll(".nav-item").forEach(button => button.classList.toggle("is-active", button.dataset.view === "live" && isGlobalRoom));
    renderRoomHeader();
    if (state.chat) await loadLiveMessages(room.id);
    else renderMessages();
    closeSidebar();
  }

  function closeSidebar() { els.sidebar.classList.remove("is-open"); els.mobileScrim.classList.remove("is-open"); }

  async function initChatBackend() {
    if (state.connecting) return false;
    state.connecting = true;
    connectionStep = "starting";
    disableChatControls();
    const config = window.USAA_CONFIG || {};
    if (!config.chatApiUrl || !config.eventsApiId) {
      showConnectionState("Live chat is not connected", "The AWS chat backend is not configured yet.");
      state.connecting = false;
      return false;
    }
    const createGuestSession = async () => {
      connectionStep = "creating guest session";
      const result = await state.chat.auth.signInAnonymously();
      if (result.error) throw result.error;
      return result.data.session;
    };
    const loadSessionData = async session => {
      connectionStep = "profile request";
      const profileResult = await state.chat.from("profiles").select("id,display_name").eq("id", session.user.id).maybeSingle();
      if (profileResult.error) throw profileResult.error;
      let displayName = profileResult.data?.display_name || "";
      state.nameConflictMessage = "";
      if (displayName) {
        const { error: claimError } = await state.chat.rpc("claim_display_name", { p_display_name: displayName });
        if (claimError) {
          if (/taken|already in use/i.test(claimError.message || "")) {
            displayName = "";
            state.nameConflictMessage = "That username is already in use. Please choose another.";
          } else {
            throw claimError;
          }
        }
      }
      state.user = { id: session.user.id, display_name: displayName, color: palettes[Math.abs(hash(displayName || session.user.id)) % palettes.length] };
      await loadLiveRooms();
    };
    try {
      connectionStep = "loading the AWS chat client";
      if (!window.USAAChat?.createClient) throw new Error("AWS chat client did not load.");
      state.chat = await window.USAAChat.createClient(config);
      connectionStep = "checking guest session";
      let { data: { session } } = await state.chat.auth.getSession();
      if (!session) session = await createGuestSession();
      try {
        await loadSessionData(session);
      } catch (error) {
        if (Number(error?.status) !== 401) throw error;
        state.chat.auth.clearSession();
        session = await createGuestSession();
        await loadSessionData(session);
      }
      if (state.user.display_name) {
        enableChatControls();
        setUser(state.user.display_name, session.user.id);
        setNameDialogMode("join");
        closeModal(els.nameModal);
      } else {
        disableChatControls();
      }
      state.reconnectAttempts = 0;
      return true;
    } catch (error) {
      console.error("AWS chat backend connection failed [" + connectionStep + "] (" + (error?.status || "no status") + "): " + (error?.message || String(error)));
      state.chat = null;
      state.user = null;
      showConnectionState("Couldn’t connect to chat", "The chat service is temporarily unavailable. You can try again.", true);
      if (!state.reconnectTimer) {
        const delay = Math.min(30000, 1500 * (2 ** Math.min(state.reconnectAttempts, 5)));
        state.reconnectAttempts = Math.min(state.reconnectAttempts + 1, 5);
        state.reconnectTimer = setTimeout(() => {
          state.reconnectTimer = null;
          void reconnectAndFinishStartup();
        }, delay);
      }
      return false;
    } finally {
      state.connecting = false;
    }
  }

  async function loadLiveRooms() {
    connectionStep = "room memberships request";
    const { data: memberships, error: membershipError } = await state.chat.from("room_members").select("room_id");
    if (membershipError) throw membershipError;
    connectionStep = "room list request";
    const { data, error } = await state.chat.from("rooms").select("id,slug,name,description,topic,visibility,created_by,expires_at,is_main").order("created_at", { ascending: true });
    if (error) throw error;
    if (!data?.length) throw new Error("No chat rooms are available. Apply the chat migration first.");
    const joined = new Set((memberships || []).map(row => String(row.room_id)));
    state.rooms = data.map((room, index) => ({ ...room, emoji: emojiFor(room.topic, room.slug), color: palettes[index % palettes.length], online: 0, isMain: Boolean(room.is_main) || String(room.id) === "global", isMember: joined.has(String(room.id)) }));
    if (!state.rooms.some(room => isGlobalRoom(room))) throw new Error("Global Chat has not been created yet. Apply the chat migration first.");
    if (!state.rooms.some(room => String(room.id) === String(state.activeRoomId))) state.activeRoomId = state.rooms.find(room => isGlobalRoom(room))?.id || state.rooms[0].id;
    renderRoomHeader();
  }

  function emojiFor(topic, slug) {
    if (slug === "global") return "🌸";
    return ({ anime: "📺", manga: "📚", manhwa: "🪷", novel: "📖", fantasy: "🪄", frieren: "🌙", shonen: "⚡", romance: "💗" })[`${topic} ${slug}`.toLowerCase().match(/anime|manga|manhwa|novel|fantasy|frieren|shonen|romance/)?.[0]] || "✦";
  }

  async function loadLiveMessages(roomId) {
    if (!state.chat) return;
    state.history[roomId] = { hasMore: false, positioned: false };
    const cutoff = new Date(Date.now() - messageRetentionMs(roomId)).toISOString();
    const { data, error } = await state.chat.from("messages").select("id,room_id,user_id,display_name,body,is_spoiler,media_path,media_kind,reactions,reply_to,created_at").eq("room_id", roomId).gte("created_at", cutoff).order("created_at", { ascending: false }).limit(50);
    if (error) {
      console.error(error);
      showToast("Messages didn’t load. Try again shortly.");
      return;
    }
    state.messages[roomId] = (data || []).reverse();
    state.history[roomId] = { hasMore: (data || []).length === 50, positioned: false };
    renderMessages();
    await subscribeRoom(roomId);
  }

  async function loadOlderMessages() {
    if (!state.chat || state.loadingOlder) return;
    const roomId = state.activeRoomId;
    const history = state.history[roomId];
    const rows = state.messages[roomId] || [];
    if (!history?.hasMore || !history.positioned || !rows.length) return;
    state.loadingOlder = true;
    const beforeHeight = els.messages.scrollHeight;
    const beforeTop = els.messages.scrollTop;
    const cutoff = new Date(Date.now() - messageRetentionMs(roomId)).toISOString();
    const oldest = rows[0];
    const { data, error } = await state.chat.from("messages").select("id,room_id,user_id,display_name,body,is_spoiler,media_path,media_kind,reactions,reply_to,created_at").eq("room_id", roomId).gte("created_at", cutoff).lt("created_at", oldest.created_at).order("created_at", { ascending: false }).limit(50);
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

  async function refreshRecentMessages(roomId) {
    if (!state.chat || state.livePollInFlight || String(roomId) !== String(state.activeRoomId)) return;
    state.livePollInFlight = true;
    try {
      const cutoff = new Date(Date.now() - messageRetentionMs(roomId)).toISOString();
      const { data, error } = await state.chat.from("messages").select("id,room_id,user_id,display_name,body,is_spoiler,media_path,media_kind,reactions,reply_to,created_at").eq("room_id", roomId).gte("created_at", cutoff).order("created_at", { ascending: false }).limit(50);
      if (error?.status === 401) {
        state.chat?.auth.clearSession();
        state.chat = null;
        void reconnectAndFinishStartup();
        return;
      }
      if (!error && String(roomId) === String(state.activeRoomId)) {
        const distanceFromBottom = els.messages.scrollHeight - els.messages.scrollTop - els.messages.clientHeight;
        const shouldStickToBottom = distanceFromBottom < 64;
        let changed = false;
        for (const message of data || []) changed = upsertLiveMessage(message, false) || changed;
        if (changed) renderMessages(shouldStickToBottom);
      }
    } finally {
      state.livePollInFlight = false;
    }
  }

  function startLiveMessageFallback(roomId) {
    if (state.livePollTimer) return;
    state.livePollTimer = setInterval(() => { void refreshRecentMessages(roomId); }, 2500);
  }

  async function subscribeRoom(roomId) {
    if (!state.chat) return;
    await state.chat.realtime.setAuth();
    const room = state.rooms.find(item => String(item.id) === String(roomId));
    const messages = state.chat.channel(`messages:${roomId}`);
    messages.on("postgres_changes", { event: "*", schema: "public", table: "messages", filter: `room_id=eq.${roomId}` }, payload => {
      if (payload.eventType === "REACTION") {
        const list = state.messages[roomId] || [];
        const row = list.find(item => String(item.id) === String(payload.new?.id));
        if (row) {
          row.reactions = payload.new.reactions || {};
          if (String(roomId) === String(state.activeRoomId)) updateMessageReactions(row);
        }
        return;
      }
      if (payload.eventType === "DELETE") {
        const list = state.messages[roomId] || [];
        state.messages[roomId] = list.filter(row => String(row.id) !== String(payload.old?.id));
        if (String(roomId) === String(state.activeRoomId)) renderMessages(false);
        return;
      }
      const row = payload?.new;
      if (!row || Date.now() - new Date(row.created_at).getTime() >= messageRetentionMs(roomId)) return;
      upsertLiveMessage(row);
    });
    const presence = state.chat.channel(`presence:room:${roomId}`, { config: { private: true, presence: { key: state.user.id } } });
    presence.on("presence", { event: "sync" }, () => {
      const participants = presence.presenceState();
      const count = Object.values(participants).reduce((sum, list) => sum + list.length, 0);
      if (room) room.online = Math.max(1, count);
      if (String(roomId) === String(state.activeRoomId)) renderRoomHeader();
    });
    state.activeChannels = [messages, presence];
    messages.subscribe(status => {
      if (status === "SUBSCRIBED") {
        if (state.livePollTimer) clearInterval(state.livePollTimer);
        state.livePollTimer = null;
        state.connectionAlertShown = false;
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        startLiveMessageFallback(roomId);
        if (!state.connectionAlertShown) {
          showToast("Live updates paused. New messages will keep syncing.");
          state.connectionAlertShown = true;
        }
      }
    });
    presence.subscribe(async status => {
      if (status === "SUBSCRIBED") {
        await presence.track({ user_id: state.user.id, display_name: state.user.display_name, joined_at: new Date().toISOString() });
      }
    });
  }

  function stableJson(value) {
    if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
    if (value && typeof value === "object") {
      return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + stableJson(value[key])).join(",") + "}";
    }
    return JSON.stringify(value);
  }

  function liveMessageContentChanged(existing, incoming) {
    const fields = ["room_id", "user_id", "display_name", "avatar_color", "badge", "created_at", "body", "is_spoiler", "media_path", "media_kind"];
    if (fields.some(key => Object.prototype.hasOwnProperty.call(incoming, key) && existing[key] !== incoming[key])) return true;
    if (Object.prototype.hasOwnProperty.call(incoming, "reply_to") && stableJson(existing.reply_to || null) !== stableJson(incoming.reply_to || null)) return true;
    if (incoming.profile?.display_name !== undefined && existing.profile?.display_name !== incoming.profile.display_name) return true;
    return false;
  }

  function liveMessageChanged(existing, incoming) {
    if (liveMessageContentChanged(existing, incoming)) return true;
    return Object.prototype.hasOwnProperty.call(incoming, "reactions") && stableJson(existing.reactions || {}) !== stableJson(incoming.reactions || {});
  }

  function upsertLiveMessage(message, render = true) {
    const list = state.messages[message.room_id] || (state.messages[message.room_id] = []);
    const existing = list.find(row => String(row.id) === String(message.id));
    if (existing) {
      if (!liveMessageChanged(existing, message)) return false;
      const contentChanged = liveMessageContentChanged(existing, message);
      Object.assign(existing, message);
      if (render && String(message.room_id) === String(state.activeRoomId) && !state.showInfo) {
        if (!contentChanged) updateMessageReactions(existing);
        else {
          const element = Array.from(els.messages.querySelectorAll("[data-message-row]"))
            .find(row => row.dataset.messageRow === String(existing.id));
          if (element) {
            element.outerHTML = renderMessage(existing);
            hydrateMediaImages();
          } else renderMessages(false);
        }
      }
      return true;
    }
    list.push(message);
    if (render) appendMessageToView(message);
    return true;
  }

  const appendLiveMessage = upsertLiveMessage;

  function hydrateMediaImages() {
    if (!state.chat) return;
    document.querySelectorAll("img[data-media-path]").forEach(image => {
      const path = image.dataset.mediaPath;
      if (state.mediaUrls.has(path)) { image.src = state.mediaUrls.get(path); return; }
      let request = state.mediaRequests.get(path);
      if (!request) {
        request = state.chat.storage.from("chat-media").download(path).then(({ data, error }) => {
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
    const activePaths = new Set(Object.entries(state.messages).flatMap(([roomId, rows]) => rows
      .filter(row => Date.now() - new Date(row.created_at).getTime() < messageRetentionMs(roomId))
      .map(row => row.media_path).filter(Boolean)));
    for (const [path, url] of state.mediaUrls) {
      if (!activePaths.has(path)) { URL.revokeObjectURL(url); state.mediaUrls.delete(path); }
    }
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
    const maxBytes = 6 * 1024 * 1024;
    if (!allowed || (requestedKind === "gif" && kind !== "gif")) { showToast(requestedKind === "gif" ? "Choose a GIF file." : "Choose a PNG, JPG, or WebP image."); return; }
    if (file.size > maxBytes) { showToast("Images and GIFs must be 6 MB or smaller."); return; }
    clearPendingAttachment();
    state.pendingFile = file;
    state.pendingObjectUrl = URL.createObjectURL(file);
    els.attachmentThumb.src = state.pendingObjectUrl;
    els.attachmentLabel.textContent = `${kind === "gif" ? "GIF" : "Image"} · ${file.name}`;
    els.attachmentPreview.classList.remove("hidden");
    els.messageInput.focus();
  }

  async function claimName(name) {
    const clean = String(name ?? "").trim().replace(/\s+/g, " ");
    if (!clean) {
      els.nameError.textContent = "Choose a suggestion or enter your own chat name.";
      els.nameInput.focus();
      return false;
    }
    if (!/^[\p{L}\p{N}_ -]{3,24}$/u.test(clean)) {
      els.nameError.textContent = "Use 3–24 letters, numbers, spaces, _ or -.";
      return false;
    }
    if (state.nameModalMode === "edit" && clean === state.user?.display_name) {
      cancelNameDialog();
      showToast("Your chat name is unchanged.");
      return true;
    }
    els.nameError.textContent = "";
    if (!state.chat || !state.user?.id) { els.nameError.textContent = "Chat is temporarily unavailable. Please try again shortly."; return false; }
    const { data, error } = await state.chat.rpc("claim_display_name", { p_display_name: clean });
    if (error || !data) {
      const nameIsTaken = /taken|already in use/i.test(error?.message || "");
      els.nameError.textContent = nameIsTaken || data === false ? "That username is already in use. Please choose another." : "That name didn’t stick. Try again.";
      return false;
    }
    setUser(clean, state.user.id);
    enableChatControls();
    setNameDialogMode("join");
    closeModal(els.nameModal);
    showToast(`Welcome in, ${clean} ✦`);
    const sharedReference = parseGroupReference(window.location.href);
    if (sharedReference?.kind === "invite" || sharedReference?.kind === "room") {
      await openSharedGroupLink();
    } else {
      const globalRoom = state.rooms.find(room => isGlobalRoom(room));
      if (globalRoom) await setActiveRoom(globalRoom.id);
    }
    return true;
  }

  async function sendMessage(body) {
    const text = body.trim();
    const file = state.pendingFile;
    if ((!text && !file) || !state.user) return false;
    if (!state.user.display_name) { openNameDialog("join"); showToast("Choose a chat name before sending a message."); return false; }
    if (!state.chat) { showToast("Chat is temporarily offline. Try again shortly."); return false; }
    const mediaType = file ? attachmentMimeType(file) : "";
    const mediaKind = mediaType === "image/gif" ? "gif" : file ? "image" : null;
    let mediaPath = null;
    if (file) {
      const extension = ({ "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" })[mediaType];
      mediaPath = `${state.activeRoomId}/${state.user.id}/${crypto.randomUUID()}.${extension}`;
      const { error: uploadError } = await state.chat.storage.from("chat-media").upload(mediaPath, file, { cacheControl: "0", upsert: false, contentType: mediaType });
      if (uploadError) { showToast("That image couldn’t upload. Try again."); return false; }
    }
    const { data, error } = await state.chat.rpc("send_message", { p_room_id: state.activeRoomId, p_body: text, p_is_spoiler: false, p_media_path: mediaPath, p_media_kind: mediaKind, p_reply_to_id: state.replyTo?.id || null });
    if (error) {
      if (mediaPath) await state.chat.storage.from("chat-media").remove([mediaPath]);
      const moderationBlock = error.status === 422 && /(?:external links|promotional messages)/i.test(error.message || "");
      showToast(moderationBlock ? error.message : error.message?.includes("rate") ? "Slow down a sec — let the room catch up." : "That message couldn’t be sent. Try again.");
      return false;
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (row) upsertLiveMessage(row);
    clearPendingAttachment();
    state.replyTo = null;
    renderReplyPreview();
    return true;
  }

  async function copyText(text, successMessage) {
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch { /* use the local clipboard fallback */ }
    if (!copied) {
      let fallback;
      try {
        fallback = document.createElement("textarea");
        fallback.value = text;
        fallback.setAttribute("readonly", "");
        fallback.style.position = "fixed";
        fallback.style.opacity = "0";
        document.body.appendChild(fallback);
        fallback.select();
        copied = document.execCommand("copy");
      } catch { copied = false; }
      finally { fallback?.remove(); }
    }
    showToast(copied ? successMessage : `Copy this group link: ${text}`);
  }

  async function createRoom() {
    if (!state.user?.display_name) { openNameDialog("join"); return; }
    const name = $("#createRoomName").value.trim();
    const visibility = $("#createRoomVisibility").value;
    if (!state.chat) { showToast("Groups are temporarily unavailable. Please try again shortly."); return; }
    if (name.length < 3) { $("#createRoomName").focus(); return; }
    const { data, error } = await state.chat.rpc("create_room", { p_name: name, p_description: "", p_topic: "Anime", p_visibility: visibility });
    if (error) { showToast(error.message?.includes("host") ? "You’ve reached the five group limit." : "Couldn’t create that group. Check the name and try again."); return; }
    const result = Array.isArray(data) ? data[0] : data;
    if (!result?.id) { showToast("The room couldn’t be created. Try again."); return; }
    if (result.invite_code) state.roomInvites[result.id] = result.invite_code;
    await loadLiveRooms();
    $("#createRoomForm").reset();
    closeModal(els.createModal);
    await setActiveRoom(result.id);
    if (result.invite_code) showToast("Private room created. Use Share to invite your people.");
    else showToast("Your new room is open ✦");
  }

  function parseGroupReference(value) {
    const clean = String(value ?? "").trim();
    if (!clean) return null;
    let target = clean;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(target) && /^(?:www\.)?[^/\s?#]+\.[a-z]{2,}(?::\d+)?(?:[/?#]|$)/i.test(target)) {
      target = `https://${target}`;
    }
    try {
      const url = new URL(target, window.location.origin);
      const sources = [url.searchParams, new URLSearchParams(url.hash.replace(/^#\??/, ""))];
      for (const params of sources) {
        const invite = params.get("invite") || params.get("invite_code") || params.get("code");
        if (invite) return { kind: "invite", value: invite };
        const room = params.get("room") || params.get("group") || params.get("group_id");
        if (room) return { kind: "room", value: room };
      }
      const pathMatch = url.pathname.match(/^\/(?:groups?|rooms?)\/([^/]+)\/?$/i);
      if (pathMatch) return { kind: "room", value: decodeURIComponent(pathMatch[1]) };
    } catch { /* raw group ID, slug, or private invite code */ }
    return { kind: "raw", value: clean };
  }

  async function joinByInvite(value) {
    if (!state.user?.display_name) { openNameDialog("join"); return; }
    const reference = parseGroupReference(value);
    if (!reference) return;
    $("#inviteError").textContent = "";
    const roomKey = reference.kind === "room" || reference.kind === "raw" ? reference.value : "";
    const room = roomKey && state.rooms.find(item => String(item.id) === roomKey || item.slug === roomKey);
    if (room?.visibility === "private") {
      if (!room.isMember) {
        $("#inviteError").textContent = "Private groups need a valid invite link or code.";
        return;
      }
      $("#inviteForm").reset();
      closeModal(els.inviteModal);
      await setActiveRoom(room.id);
      showToast("You’re in. Welcome to the group ✦");
      return;
    }
    if (reference.kind === "room" && !room) {
      $("#inviteError").textContent = "That group link is no longer available. Ask for a fresh link.";
      return;
    }
    if (room?.visibility === "public") {
      if (!state.chat) { $("#inviteError").textContent = "Chat is temporarily offline. Try again shortly."; return; }
      if (!room.isMain && !room.isMember) {
        const { error } = await state.chat.rpc("join_public_room", { p_room_id: room.id });
        if (error) { $("#inviteError").textContent = "That public group couldn’t be joined. Try again."; return; }
      }
      room.isMember = true;
      $("#inviteForm").reset();
      closeModal(els.inviteModal);
      await setActiveRoom(room.id);
      showToast("You’re in. Welcome to the group ✦");
      return;
    }
    if (!state.chat) { $("#inviteError").textContent = "Chat is temporarily offline. Try again shortly."; return; }
    const inviteCode = reference.value;
    const { data, error } = await state.chat.rpc("join_private_room", { p_invite_code: inviteCode });
    if (error || !data) { $("#inviteError").textContent = "That invite is expired or not valid."; return; }
    const roomId = Array.isArray(data) ? data[0]?.room_id || data[0]?.id : data.room_id || data.id || data;
    if (!roomId) { $("#inviteError").textContent = "That invite is expired or not valid."; return; }
    await loadLiveRooms();
    const invitedRoom = state.rooms.find(item => String(item.id) === String(roomId));
    if (!invitedRoom) { $("#inviteError").textContent = "That group is no longer available."; return; }
    invitedRoom.isMember = true;
    if (reference.kind === "invite") state.roomInvites[invitedRoom.id] = reference.value;
    $("#inviteForm").reset();
    closeModal(els.inviteModal);
    await setActiveRoom(invitedRoom.id);
    showToast("You’re in. Welcome to the group ✦");
  }

  async function openSharedGroupLink() {
    const reference = parseGroupReference(window.location.href);
    if (!reference || (reference.kind !== "invite" && reference.kind !== "room")) return;
    $("#inviteError").textContent = "";
    openModal(els.inviteModal, "#inviteInput");
    $("#inviteInput").value = window.location.href;
    await joinByInvite(window.location.href);
  }

  function toggleMessageReaction(messageId, emoji, button) {
    const message = activeMessages().find(row => String(row.id) === String(messageId));
    if (!message || !state.chat) { showToast("Chat is temporarily offline. Try again shortly."); return; }
    if (button) button.disabled = true;
    state.chat.rpc("toggle_message_reaction", { p_message_id: messageId, p_emoji: emoji }).then(({ data, error }) => {
      if (error) { showToast("That reaction couldn’t be saved. Try again."); return; }
      message.reactions = data || {};
      updateMessageReactions(message);
    }).finally(() => { if (button?.isConnected) button.disabled = false; });
  }

  function handleMessageClick(event) {
    const openReactions = event.target.closest("[data-open-reactions]");
    if (openReactions) {
      openEmojiPicker(openReactions, openReactions.dataset.openReactions);
      return;
    }
    const replyButton = event.target.closest("[data-reply]");
    if (replyButton) {
      const message = activeMessages().find(row => String(row.id) === replyButton.dataset.reply);
      if (message) {
        state.replyTo = { id: message.id, display_name: message.display_name || "Anime fan", body: message.is_spoiler ? "Spoiler message" : (message.body || (message.media_kind ? "Shared media" : "")) };
        renderReplyPreview();
        els.messageInput.focus();
      }
      return;
    }
    const quoteButton = event.target.closest("[data-quote-message]");
    if (quoteButton) {
      const target = document.querySelector(`[data-message-row="${CSS.escape(quoteButton.dataset.quoteMessage)}"]`);
      target?.scrollIntoView({ behavior: "smooth", block: "center" });
      target?.classList.add("message-highlight");
      setTimeout(() => target?.classList.remove("message-highlight"), 1100);
      return;
    }
    const copyButton = event.target.closest("[data-copy-message]");
    if (copyButton) {
      const message = activeMessages().find(row => String(row.id) === copyButton.dataset.copyMessage);
      if (message) copyText(message.body || message.media_path || "", "Message copied");
      return;
    }
    const reveal = event.target.closest("[data-reveal]");
    if (reveal) {
      const message = activeMessages().find(row => String(row.id) === reveal.dataset.reveal);
      if (message) { message.revealed = true; renderMessages(false); }
      return;
    }
    const reaction = event.target.closest("[data-reaction], [data-quick-reaction]");
    if (reaction) {
      toggleMessageReaction(reaction.dataset.message, reaction.dataset.reaction || reaction.dataset.quickReaction, reaction);
      return;
    }
    const report = event.target.closest("[data-report]");
    if (report) {
      if (!state.chat) { showToast("Chat is temporarily offline. Try again shortly."); return; }
      if (!window.confirm("Report this message to moderators? A community report will be sent.")) return;
      if (report.disabled) return;
      report.disabled = true;
      state.chat.rpc("report_message", { p_message_id: report.dataset.report, p_reason: "Community report" })
        .then(({ error }) => showToast(error ? "Couldn’t send report." : "Thanks — your report was submitted."))
        .finally(() => { if (report.isConnected) report.disabled = false; });
    }
  }

  function recentEmojiList() {
    try { return JSON.parse(localStorage.getItem("usaa.recent-emojis") || "[]").filter(item => typeof item === "string").slice(0, 24); }
    catch { return []; }
  }

  function renderEmojiCategories() {
    const data = window.USAA_EMOJI_DATA || [];
    const names = ["All", "Recent", ...new Set(data.map(item => item[2]))];
    const short = {
      "Smileys & Emotion": "Smileys", "People & Body": "People", "Animals & Nature": "Nature",
      "Food & Drink": "Food", "Travel & Places": "Travel", "Activities": "Activity",
      "Objects": "Objects", "Symbols": "Symbols", "Flags": "Flags"
    };
    els.emojiCategories.innerHTML = names.map(name => `<button type="button" class="emoji-category ${state.emojiCategory === name ? "is-active" : ""}" data-emoji-category="${escapeHtml(name)}" aria-pressed="${state.emojiCategory === name}">${escapeHtml(name === "Recent" ? "Recent" : name === "All" ? "All" : short[name] || name)}</button>`).join("");
  }

  const emojiGlyphCache = new Map();
  let emojiGlyphCanvas = null;
  let emojiGlyphContext = null;
  let missingEmojiPixels = null;

  function emojiGlyphPixels(emoji) {
    if (!emojiGlyphCanvas) {
      emojiGlyphCanvas = document.createElement("canvas");
      emojiGlyphCanvas.width = 72;
      emojiGlyphCanvas.height = 48;
      emojiGlyphContext = emojiGlyphCanvas.getContext("2d", { willReadFrequently: true });
      if (!emojiGlyphContext) return null;
      emojiGlyphContext.textAlign = "left";
      emojiGlyphContext.textBaseline = "top";
      emojiGlyphContext.font = '32px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
      emojiGlyphContext.fillStyle = "#16131f";
    }
    if (!emojiGlyphContext) return null;
    emojiGlyphContext.clearRect(0, 0, emojiGlyphCanvas.width, emojiGlyphCanvas.height);
    emojiGlyphContext.fillText(emoji, 2, 2, emojiGlyphCanvas.width - 4);
    return emojiGlyphContext.getImageData(0, 0, emojiGlyphCanvas.width, emojiGlyphCanvas.height).data;
  }
  function isEmojiAvailableInPalette(emoji) {
    if (emoji === "🇨🇶") return false;
    const codePoints = Array.from(emoji, character => character.codePointAt(0));
    if (codePoints.includes(0x200D) && codePoints.includes(0x1FA70)) return false;
    if (codePoints.some(codePoint => unavailableEmojiCodePoints.has(codePoint))) return false;
    if (emojiGlyphCache.has(emoji)) return emojiGlyphCache.get(emoji);

    const pixels = emojiGlyphPixels(emoji);
    if (!pixels) return true;
    if (!missingEmojiPixels) missingEmojiPixels = emojiGlyphPixels(String.fromCodePoint(0x10FFFF));
    let difference = 0;
    let visible = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      if (pixels[index + 3] > 8) visible += pixels[index + 3];
      if (pixels[index] !== missingEmojiPixels[index] || pixels[index + 1] !== missingEmojiPixels[index + 1] || pixels[index + 2] !== missingEmojiPixels[index + 2] || pixels[index + 3] !== missingEmojiPixels[index + 3]) difference += 1;
      if (difference > 24 && visible > 24) break;
    }
    const supported = difference > 24 && visible > 24;
    emojiGlyphCache.set(emoji, supported);
    return supported;
  }

  function renderEmojiResults(reset = true) {
    const data = window.USAA_EMOJI_DATA || [];
    if (reset) state.emojiShown = 0;
    const query = (els.emojiSearch.value || "").trim().toLowerCase();
    let source = state.emojiCategory === "Recent"
      ? recentEmojiList().map(emoji => data.find(item => item[0] === emoji)).filter(Boolean)
      : data.filter(item => state.emojiCategory === "All" || item[2] === state.emojiCategory);
    if (query) source = source.filter(item => item[1].toLowerCase().includes(query) || item[0].includes(query));
    state.emojiFiltered = source;
    const targetCount = state.emojiShown + 120;
    const shown = [];
    let scanned = 0;
    while (shown.length < targetCount && scanned < source.length) {
      const item = source[scanned++];
      if (isEmojiAvailableInPalette(item[0])) shown.push(item);
    }
    state.emojiShown = shown.length;
    state.emojiHasMore = scanned < source.length;
    els.emojiGrid.innerHTML = shown.map(item => `<button class="emoji-choice" type="button" data-emoji="${escapeHtml(item[0])}" aria-label="${escapeHtml(item[1])}" title="${escapeHtml(item[1])}">${escapeHtml(item[0])}</button>`).join("");
    els.emojiCount.textContent = shown.length
      ? `Showing ${shown.length} supported emojis`
      : state.emojiCategory === "Recent" && !query
        ? source.length ? "No recently used supported emojis are available on this device." : "Use an emoji once and it will appear here."
        : "No supported emojis match that search.";
  }

  function loadEmojiData() {
    if (Array.isArray(window.USAA_EMOJI_DATA)) return Promise.resolve(window.USAA_EMOJI_DATA);
    if (state.emojiDataPromise) return state.emojiDataPromise;
    state.emojiDataPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/emoji-data.js?v=20261225-lazy-emoji1";
      script.async = true;
      script.onload = () => {
        if (Array.isArray(window.USAA_EMOJI_DATA)) resolve(window.USAA_EMOJI_DATA);
        else reject(new Error("Emoji data did not load."));
      };
      script.onerror = () => reject(new Error("Emoji data could not load."));
      document.head.append(script);
    }).catch(error => {
      state.emojiDataPromise = null;
      throw error;
    });
    return state.emojiDataPromise;
  }

  function positionEmojiPicker(trigger) {
    const rect = trigger.getBoundingClientRect();
    const pickerWidth = els.emojiPicker.offsetWidth || Math.min(390, window.innerWidth - 20);
    const pickerHeight = els.emojiPicker.offsetHeight || Math.min(430, window.innerHeight - 24);
    const margin = 10;
    const gap = 8;
    const maxLeft = Math.max(margin, window.innerWidth - pickerWidth - margin);
    const left = Math.max(margin, Math.min(rect.left, maxLeft));
    const roomBelow = window.innerHeight - rect.bottom - margin;
    const roomAbove = rect.top - margin;
    const placeBelow = roomBelow >= pickerHeight + gap || roomBelow >= roomAbove;
    const preferredTop = placeBelow ? rect.bottom + gap : rect.top - pickerHeight - gap;
    const maxTop = Math.max(margin, window.innerHeight - pickerHeight - margin);
    const top = Math.max(margin, Math.min(preferredTop, maxTop));
    els.emojiPicker.style.left = left + "px";
    els.emojiPicker.style.top = top + "px";
  }

  async function openEmojiPicker(trigger, reactionMessageId = null) {
    const wasOpen = !els.emojiPicker.classList.contains("hidden");
    if (wasOpen && reactionMessageId === null && state.reactionTarget === null) {
      els.emojiPicker.classList.add("hidden");
      return;
    }
    state.reactionTarget = reactionMessageId;
    if (reactionMessageId === null) {
      state.emojiCaretStart = els.messageInput.selectionStart ?? els.messageInput.value.length;
      state.emojiCaretEnd = els.messageInput.selectionEnd ?? state.emojiCaretStart;
    }
    state.emojiCategory = "All";
    els.emojiSearch.value = "";
    els.emojiCategories.innerHTML = "";
    els.emojiGrid.innerHTML = "";
    els.emojiCount.textContent = "Loading emojis…";
    els.emojiPicker.classList.remove("hidden");
    positionEmojiPicker(trigger);
    try {
      await loadEmojiData();
      if (els.emojiPicker.classList.contains("hidden")) return;
      renderEmojiCategories();
      renderEmojiResults();
      positionEmojiPicker(trigger);
    } catch {
      if (!els.emojiPicker.classList.contains("hidden")) els.emojiCount.textContent = "Emoji search is unavailable. Try opening the picker again.";
      showToast("Emojis couldn’t load. Please try again.");
    }
  }

  function renderReplyPreview() {
    if (!state.replyTo) {
      els.replyPreview.classList.add("hidden");
      els.replyPreviewText.textContent = "";
      return;
    }
    els.replyPreviewText.textContent = `Replying to ${state.replyTo.display_name}: ${state.replyTo.body || "Shared media"}`;
    els.replyPreview.classList.remove("hidden");
  }

  function render() { renderRoomHeader(); renderMessages(); }

  function bindEvents() {
    document.addEventListener("keydown", trapModalFocus);
    document.body.addEventListener("click", event => {
      const clickPath = event.composedPath?.() || [];
      const clickedInsidePicker = clickPath.includes(els.emojiPicker) || Boolean(event.target.closest("#emojiPicker"));
      if (!clickedInsidePicker && !event.target.closest("#emojiButton") && !event.target.closest("[data-open-reactions]")) {
        els.emojiPicker.classList.add("hidden");
        state.reactionTarget = null;
      }
      const retryChat = event.target.closest("[data-retry-chat]");
      if (retryChat) {
        if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
        state.reconnectTimer = null;
        state.reconnectAttempts = 0;
        void reconnectAndFinishStartup();
        return;
      }
      const inviteCard = event.target.closest("[data-card-invite]");
      if (inviteCard) { void joinByInvite(inviteCard.dataset.cardInvite); return; }
      const roomCard = event.target.closest("[data-card-room]");
      if (roomCard) { void setActiveRoom(roomCard.dataset.cardRoom); return; }
      const roomButton = event.target.closest("[data-room]");
      if (roomButton) { void setActiveRoom(roomButton.dataset.room); return; }
      const close = event.target.closest("[data-close]");
      if (close) { closeModal(document.getElementById(close.dataset.close)); return; }
      const copyId = event.target.closest("[data-copy-room-id]");
      if (copyId) copyText(copyId.dataset.copyRoomId, `Group ID copied: ${copyId.dataset.copyRoomId}`);
    });
    els.messages.addEventListener("click", handleMessageClick);
    els.roomGrid.addEventListener("keydown", event => {
      const inviteCard = event.target.closest("[data-card-invite]");
      if (inviteCard && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        void joinByInvite(inviteCard.dataset.cardInvite);
        return;
      }
      const roomCard = event.target.closest("[data-card-room]");
      if (!roomCard || (event.key !== "Enter" && event.key !== " ")) return;
      event.preventDefault();
      void setActiveRoom(roomCard.dataset.cardRoom);
    });
    document.querySelectorAll(".nav-item[data-view]").forEach(button => button.addEventListener("click", () => button.dataset.view === "live" ? setActiveRoom(state.rooms.find(room => isGlobalRoom(room))?.id || state.activeRoomId) : openDirectory()));
    els.nameSuggestions.addEventListener("click", event => { const pick = event.target.closest("[data-name]"); if (!pick) return; els.nameInput.value = pick.dataset.name; document.querySelectorAll(".name-pick").forEach(button => button.classList.toggle("selected", button === pick)); });
    $("#refreshNames").addEventListener("click", renderNameSuggestions);
    $("#nameForm").addEventListener("submit", event => { event.preventDefault(); claimName(els.nameInput.value || state.nameChoices[0]); });
    els.cancelName.addEventListener("click", cancelNameDialog);
    els.nameModal.addEventListener("click", event => { if (event.target === els.nameModal && state.user?.display_name) cancelNameDialog(); });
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
    $("#emojiButton").addEventListener("click", event => openEmojiPicker(event.currentTarget));
    els.emojiSearch.addEventListener("input", () => renderEmojiResults());
    els.emojiCategories.addEventListener("click", event => {
      const button = event.target.closest("[data-emoji-category]");
      if (!button) return;
      state.emojiCategory = button.dataset.emojiCategory;
      els.emojiCategories.querySelectorAll("[data-emoji-category]").forEach(categoryButton => {
        const isActive = categoryButton === button;
        categoryButton.classList.toggle("is-active", isActive);
        categoryButton.setAttribute("aria-pressed", String(isActive));
      });
      renderEmojiResults();
    });
    els.emojiGrid.addEventListener("scroll", () => {
      if (els.emojiGrid.scrollTop + els.emojiGrid.clientHeight >= els.emojiGrid.scrollHeight - 48 && state.emojiHasMore) renderEmojiResults(false);
    });
    els.emojiPicker.addEventListener("click", event => {
      const choice = event.target.closest("[data-emoji]");
      if (!choice) return;
      const emoji = choice.dataset.emoji;
      try {
        const recent = [emoji, ...recentEmojiList().filter(item => item !== emoji)].slice(0, 24);
        localStorage.setItem("usaa.recent-emojis", JSON.stringify(recent));
      } catch { /* emoji insertion still works without storage */ }
      if (state.reactionTarget) {
        const messageId = state.reactionTarget;
        state.reactionTarget = null;
        els.emojiPicker.classList.add("hidden");
        toggleMessageReaction(messageId, emoji);
        return;
      }
      const length = els.messageInput.value.length;
      const start = Math.min(state.emojiCaretStart ?? els.messageInput.selectionStart ?? length, length);
      const end = Math.min(Math.max(start, state.emojiCaretEnd ?? start), length);
      els.messageInput.setRangeText(emoji, start, end, "end");
      els.messageInput.dispatchEvent(new Event("input", { bubbles: true }));
      state.emojiCaretStart = els.messageInput.selectionStart;
      state.emojiCaretEnd = els.messageInput.selectionEnd;
      els.messageInput.focus();
    });
    $("#cancelReply").addEventListener("click", () => {
      state.replyTo = null;
      renderReplyPreview();
      els.messageInput.focus();
    });
    $("#attachButton").addEventListener("click", () => els.attachInput.click());
    $("#gifButton").addEventListener("click", () => els.gifInput.click());
    els.attachInput.addEventListener("change", () => selectAttachment(els.attachInput.files?.[0], "image"));
    els.gifInput.addEventListener("change", () => selectAttachment(els.gifInput.files?.[0], "gif"));
    $("#clearAttachment").addEventListener("click", clearPendingAttachment);
    $("#addRoom").addEventListener("click", () => openModal(els.createModal));
    $("#directoryCreate").addEventListener("click", () => openModal(els.createModal));
    $("#exploreRooms").addEventListener("click", openDirectory);
    $("#joinGroup").addEventListener("click", () => {
      $("#inviteError").textContent = "";
      $("#inviteInput").value = $("#roomSearch").value.trim();
      openModal(els.inviteModal, "#inviteInput");
    });
    $("#createRoomForm").addEventListener("submit", event => { event.preventDefault(); createRoom(event.currentTarget); });
    $("#shareRoom").addEventListener("click", async () => {
      const room = currentRoom();
      if (!room || room.isMain) { showToast("Choose a group to share its link."); return; }
      let invite = state.roomInvites[room.id];
      if (room.visibility === "private" && !invite && state.chat) {
        const { data, error } = await state.chat.rpc("create_room_invite", { p_room_id: room.id });
        if (error || !data) { showToast("Couldn’t create an invite link. Try again."); return; }
        invite = data;
        state.roomInvites[room.id] = invite;
      }
      if (room.visibility === "private" && !invite) { showToast("Create a new private invite link and try again."); return; }
      const url = new URL(window.location.href);
      url.search = "";
      url.hash = "";
      if (room.visibility === "private" && invite) url.searchParams.set("invite", invite);
      else url.searchParams.set("room", room.id);
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
      await copyText(url.toString(), room.visibility === "private" ? "Private group link copied ✦" : "Group link copied ✦");
    });
    $("#profileButton").addEventListener("click", () => openNameDialog("edit"));
    $("#inviteForm").addEventListener("submit", event => { event.preventDefault(); joinByInvite($("#inviteInput").value); });
    $("#mobileMenu").addEventListener("click", () => { els.sidebar.classList.add("is-open"); els.mobileScrim.classList.add("is-open"); });
    els.mobileScrim.addEventListener("click", closeSidebar);
    $("#roomSearch").addEventListener("input", searchDirectory);
    $("#categoryPills").addEventListener("click", event => { const button = event.target.closest("[data-category]"); if (!button) return; state.groupFilter = button.dataset.category; document.querySelectorAll(".filter-tab").forEach(pill => pill.classList.toggle("selected", pill === button)); renderDirectory(); });
    els.messages.addEventListener("scroll", () => {
      if (els.messages.scrollHeight - els.messages.scrollTop - els.messages.clientHeight < 40) $("#newMessagePill").classList.add("hidden");
      if (els.messages.scrollTop < 34) loadOlderMessages();
    });
  }

  async function finishStartup() {
    if (state.startupComplete) {
      if (state.user?.display_name) {
        const activeRoom = state.rooms.find(room => String(room.id) === String(state.activeRoomId));
        const roomToResume = activeRoom && (activeRoom.visibility !== "private" || activeRoom.isMember)
          ? activeRoom
          : state.rooms.find(room => isGlobalRoom(room));
        if (roomToResume) await setActiveRoom(roomToResume.id);
      } else {
        await renderNameSuggestions();
        if (state.nameConflictMessage) {
          els.nameError.textContent = state.nameConflictMessage;
          state.nameConflictMessage = "";
        }
        openNameDialog("join", true);
      }
      return;
    }
    if (state.user?.display_name) {
      const sharedReference = parseGroupReference(window.location.href);
      if (sharedReference?.kind === "invite" || sharedReference?.kind === "room") {
        await openSharedGroupLink();
      } else {
        await setActiveRoom(state.rooms.find(room => isGlobalRoom(room))?.id || state.activeRoomId);
      }
    } else {
      await renderNameSuggestions();
      if (state.nameConflictMessage) {
        els.nameError.textContent = state.nameConflictMessage;
        state.nameConflictMessage = "";
      }
      openNameDialog("join", true);
    }
    state.startupComplete = true;
    if (!state.housekeepingTimer) state.housekeepingTimer = setInterval(() => {
      for (const [roomId, rows] of Object.entries(state.messages)) state.messages[roomId] = rows.filter(row => Date.now() - new Date(row.created_at).getTime() < messageRetentionMs(roomId));
      cleanupExpiredMediaUrls();
      expireLocalRooms();
      if (!state.showInfo) renderMessages(false);
    }, 60_000);
  }

  async function reconnectAndFinishStartup() {
    const connected = await initChatBackend();
    if (connected) await finishStartup();
  }

  async function boot() {
    render();
    bindEvents();
    await reconnectAndFinishStartup();
  }

  boot();
})();



