import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const $ = (id) => document.getElementById(id);
const state = { supabase: null, user: null, chats: [], activeChat: null, messages: [], timer: null };
const showToast = (message) => { const toast = $("toast"); toast.textContent = message; toast.classList.add("show"); setTimeout(() => toast.classList.remove("show"), 2600); };
const setError = (message = "") => { $("setupError").textContent = message; };
const showModal = (mode, closable = false) => {
  $("setupModal").classList.add("visible"); $("closeSetup").hidden = !closable;
  for (const id of ["connectFields", "authFields", "profileFields", "newChatFields"]) $(id).hidden = true;
  const modes = {
    connect: ["Set up Messages", "Connect your Supabase project, then sign in or create your account.", "connectFields"],
    auth: ["Welcome back", "Sign in, or create an account to begin private conversations.", "authFields"],
    profile: ["Choose your name", "This name is shown in your chat list.", "profileFields"],
    newChat: ["New conversation", "Find someone by their username and start a private chat.", "newChatFields"],
  };
  const [title, copy, panel] = modes[mode]; $("setupTitle").textContent = title; $("setupCopy").textContent = copy; $(panel).hidden = false; setError("");
};
const withBusy = async (button, action) => {
  setError(""); button.disabled = true;
  try { return await action(); }
  catch (error) { const message = error?.message ?? String(error); setError(message); showToast(message); }
  finally { button.disabled = false; }
};
const requireClient = () => { if (!state.supabase) throw new Error("Connect to Supabase first."); };
const requireUser = () => { requireClient(); if (!state.user) throw new Error("Sign in first."); return state.user; };
const invoke = async (name, body = {}) => {
  const { data, error } = await state.supabase.functions.invoke(name, { body });
  if (error) { let detail = error.message; try { detail += `: ${await error.context.text()}`; } catch {} throw new Error(detail); }
  return data;
};
const initials = (name = "?") => name.trim().split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map((x) => x[0]).join("").toUpperCase() || "?";

async function loadProfile() {
  const { data, error } = await state.supabase.from("profiles").select("username").eq("user_id", state.user.id).maybeSingle();
  if (error) throw error;
  if (!data) { showModal("profile"); return false; }
  state.username = data.username;
  $("accountName").textContent = data.username; $("accountEmail").textContent = state.user.email || "Signed in"; $("accountCaption").textContent = `Signed in as ${data.username}`; $("avatar").textContent = initials(data.username);
  return true;
}

async function loadChats() {
  if (!state.user) return;
  const { data, error } = await state.supabase.rpc("list_my_private_chats");
  if (error) throw error;
  state.chats = data ?? [];
  const list = $("chatList"); list.replaceChildren();
  if (!state.chats.length) { const empty = document.createElement("div"); empty.className = "empty-side"; empty.textContent = "No conversations yet. Start one with a username."; list.append(empty); return; }
  for (const chat of state.chats) {
    const row = document.createElement("div"); row.className = `chat-row${state.activeChat?.chat_id === chat.chat_id ? " active" : ""}`; row.onclick = () => openChat(chat);
    const avatar = document.createElement("div"); avatar.className = "chat-avatar"; avatar.textContent = initials(chat.other_username);
    const preview = document.createElement("div"); preview.className = "chat-preview";
    const name = document.createElement("strong"); name.textContent = chat.other_username;
    const sub = document.createElement("span"); sub.textContent = chat.chat_id === state.activeChat?.chat_id ? "Active conversation" : "Tap to open";
    preview.append(name, sub); row.append(avatar, preview); list.append(row);
  }
  filterChats();
}

function filterChats() {
  const query = $("searchChats").value.trim().toLowerCase();
  for (const row of $("chatList").children) row.hidden = !!query && !row.textContent.toLowerCase().includes(query);
}

async function loadMessages() {
  if (!state.activeChat || !state.user) return;
  const result = await invoke("get-pending");
  const relevant = (result.messages ?? []).filter((message) => message.chat_id === state.activeChat.chat_id);
  const existing = new Set(state.messages.map((message) => message.message_id));
  const merged = new Map(state.messages.map((message) => [message.message_id, message]));
  for (const message of relevant) merged.set(message.message_id, message);
  state.messages = [...merged.values()].sort((a, b) => a.created_at.localeCompare(b.created_at));
  renderMessages();
  for (const message of relevant) if (!existing.has(message.message_id)) {
    await invoke("ack-message", { message_id: message.message_id, status: "DELIVERED" });
  }
}

function renderMessages() {
  const thread = $("thread"); thread.replaceChildren();
  if (!state.activeChat) {
    const welcome = document.createElement("div"); welcome.className = "welcome";
    welcome.innerHTML = '<div class="welcome-icon">✦</div><h1>Your conversations</h1><p>Start a private conversation to begin messaging.</p><button id="welcomeStartBtn">New message</button>';
    thread.append(welcome); $("welcomeStartBtn").onclick = () => showModal("newChat", true); $("messageText").disabled = true; $("sendBtn").disabled = true; return;
  }
  if (!state.messages.length) { const empty = document.createElement("div"); empty.className = "welcome"; empty.innerHTML = '<div class="welcome-icon">☼</div><h1>Say hello</h1><p>Messages are temporary and expire after the configured Redis retention period.</p>'; thread.append(empty); }
  for (const message of state.messages) {
    const mine = message.sender_id === state.user.id;
    const wrap = document.createElement("div"); wrap.className = `bubble-wrap ${mine ? "mine" : "theirs"}`;
    const bubble = document.createElement("div"); bubble.className = "bubble"; bubble.textContent = message.content;
    const meta = document.createElement("div"); meta.className = "bubble-meta"; meta.textContent = new Date(message.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    wrap.append(bubble, meta);
    if (!mine) { const actions = document.createElement("div"); actions.className = "bubble-actions"; const read = document.createElement("button"); read.textContent = "Mark read"; read.onclick = async () => { try { await invoke("ack-message", { message_id: message.message_id, status: "READ" }); read.textContent = "Read"; } catch (e) { showToast(e.message); } }; actions.append(read); wrap.append(actions); }
    thread.append(wrap);
  }
  thread.scrollTop = thread.scrollHeight; $("messageText").disabled = false; $("sendBtn").disabled = false;
}

async function openChat(chat) {
  state.activeChat = chat; state.messages = []; $("peerName").textContent = chat.other_username; $("peerState").textContent = "Private conversation"; $("peerAvatar").textContent = initials(chat.other_username); $("peerAvatar").style.background = "#3d6db4";
  document.querySelector(".app").classList.add("chat-open");
  await loadChats(); renderMessages();
  try { await loadMessages(); } catch (error) { showToast(error.message); }
}

$("connectBtn").onclick = () => withBusy($("connectBtn"), async () => {
  const url = $("projectUrl").value.trim().replace(/\/$/, ""), key = $("anonKey").value.trim();
  if (!url || !key) throw new Error("Enter the Supabase project URL and publishable/anon key.");
  state.supabase = createClient(url, key); localStorage.setItem("messagesProjectUrl", url); localStorage.setItem("messagesAnonKey", key);
  const { data: { session } } = await state.supabase.auth.getSession();
  $("setupModal").classList.remove("visible");
  if (session) { state.user = session.user; await afterSignIn(); } else showModal("auth");
});
$("signinBtn").onclick = () => withBusy($("signinBtn"), async () => {
  requireClient(); const { data, error } = await state.supabase.auth.signInWithPassword({ email: $("email").value.trim(), password: $("password").value });
  if (error) throw error; state.user = data.user; $("setupModal").classList.remove("visible"); await afterSignIn();
});
$("signupBtn").onclick = () => withBusy($("signupBtn"), async () => {
  requireClient(); const { data, error } = await state.supabase.auth.signUp({ email: $("email").value.trim(), password: $("password").value });
  if (error) throw error;
  if (!data.session) throw new Error("Supabase accepted this signup but did not issue a session. Email confirmation is enabled in the Supabase project. Use an existing account, or turn off Confirm email in Authentication → Sign In / Providers → Email before creating accounts.");
  state.user = data.user; await afterSignIn();
});
async function afterSignIn() {
  $("accountName").textContent = "Setting up…";
  try {
    const hasProfile = await loadProfile();
    if (!hasProfile) return;
    $("setupModal").classList.remove("visible");
    await loadChats();
    if (!state.activeChat && state.chats.length) await openChat(state.chats[0]);
    else if (!state.chats.length) renderMessages();
    showToast(`Welcome, ${state.username}`);
  } catch (error) {
    // A chat-list failure must not send an established user back through profile setup.
    if (!state.username) showModal("profile");
    $("accountName").textContent = state.username || "Signed in";
    $("accountEmail").textContent = state.user?.email || "Signed in";
    showToast(`Signed in, but could not load chats: ${error.message}`);
  }
}
$("saveProfileBtn").onclick = () => withBusy($("saveProfileBtn"), async () => {
  const user = requireUser(), username = $("username").value.trim(); if (username.length < 2 || username.length > 40) throw new Error("Username must be 2–40 characters.");
  const { error } = await state.supabase.from("profiles").insert({ user_id: user.id, username }); if (error) throw error;
  $("setupModal").classList.remove("visible"); await loadProfile(); await loadChats(); showToast("Profile ready");
});
$("newChatBtn").onclick = () => showModal("newChat", true);
$("settingsBtn").onclick = () => showModal("newChat", true);
$("searchChats").addEventListener("input", filterChats);
$("editBtn").onclick = () => showToast("Touch and hold a conversation to manage it.");
$("welcomeStartBtn").onclick = () => showModal("newChat", true);
$("cancelNewChat").onclick = () => $("setupModal").classList.remove("visible");
$("closeSetup").onclick = () => $("setupModal").classList.remove("visible");
$("createChatBtn").onclick = () => withBusy($("createChatBtn"), async () => {
  requireUser(); const username = $("otherUserId").value.trim(); if (!username) throw new Error("Enter the other person's username.");
  const { data: found, error: findError } = await state.supabase.rpc("find_user_by_username", { search_username: username }); if (findError) throw findError;
  if (!found?.length) throw new Error("No other user found with that username. They need to create a profile first.");
  const { data, error } = await state.supabase.rpc("create_private_chat", { other_user_id: found[0].user_id }); if (error) throw error;
  $("setupModal").classList.remove("visible"); await loadChats(); const chat = state.chats.find((item) => item.chat_id === data); if (chat) await openChat(chat); showToast("Conversation started");
});
$("composer").onsubmit = (event) => { event.preventDefault(); withBusy($("sendBtn"), async () => {
  requireUser(); if (!state.activeChat) throw new Error("Choose a conversation first.");
  const content = $("messageText").value.trim(); if (!content) return;
  const result = await invoke("send-message", { chat_id: state.activeChat.chat_id, recipient_id: state.activeChat.other_user_id, content });
  state.messages.push(result.message); $("messageText").value = ""; renderMessages();
}); };
$("refreshBtn").onclick = async () => { try { await loadChats(); await loadMessages(); } catch (error) { showToast(error.message); } };
$("backBtn").onclick = () => document.querySelector(".app").classList.remove("chat-open");
$("signoutBtn").onclick = async () => { if (!state.supabase) return; await state.supabase.auth.signOut(); state.user = null; state.activeChat = null; state.chats = []; state.messages = []; $("chatList").innerHTML = '<div class="empty-side">Sign in to start a conversation.</div>'; $("accountName").textContent = "Not signed in"; $("accountEmail").textContent = "Connect your account"; $("avatar").textContent = "?"; $("accountCaption").textContent = "Private conversations"; renderMessages(); showModal("auth"); };

const configuredUrl = window.APP_CONFIG?.supabaseUrl;
const configuredKey = window.APP_CONFIG?.supabaseAnonKey;
if (configuredUrl && configuredKey && configuredKey !== "PASTE_SUPABASE_PUBLISHABLE_KEY_HERE") {
  state.supabase = createClient(configuredUrl, configuredKey);
  state.supabase.auth.getSession().then(async ({ data: { session } }) => {
    if (!session) { showModal("auth"); return; }
    state.user = session.user;
    await afterSignIn();
  });
} else {
  $("projectUrl").value = configuredUrl || "";
  showModal("connect");
}

window.addEventListener("beforeunload", () => { if (state.timer) clearInterval(state.timer); });
document.addEventListener("visibilitychange", () => { if (!document.hidden && state.user && state.activeChat) loadMessages().catch((error) => showToast(error.message)); });
setInterval(() => { if (!document.hidden && state.user && state.activeChat) loadMessages().catch(() => {}); }, 5000);
