import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

let supabase = null;
let projectUrl = "";
const $ = (id) => document.getElementById(id);
const log = (title, value) => {
  const line = `[${new Date().toLocaleTimeString()}] ${title}\n${typeof value === "string" ? value : JSON.stringify(value, null, 2)}\n\n`;
  $("log").textContent = line + $("log").textContent;
};
const currentUser = async () => {
  if (!supabase) throw new Error("Connect to Supabase first.");
  const { data, error } = await supabase.auth.getUser();
  if (error) throw error;
  if (!data.user) throw new Error("Sign in first.");
  return data.user;
};
const run = async (title, action) => {
  try { const result = await action(); log(title, result ?? "Success"); return result; }
  catch (error) { log(`${title} failed`, error.message ?? String(error)); alert(error.message ?? String(error)); }
};
const invoke = async (name, body = {}) => {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    let detail = error.message;
    try { detail += `\n${await error.context.text()}`; } catch { /* no response body */ }
    throw new Error(detail);
  }
  return data;
};
const renderMessages = (messages) => {
  const box = $("messages");
  box.replaceChildren();
  if (!messages.length) { box.innerHTML = '<p class="empty">No pending messages.</p>'; return; }
  for (const message of messages) {
    const item = document.createElement("article"); item.className = "message";
    const meta = document.createElement("div"); meta.className = "message-meta";
    meta.textContent = `From ${message.sender_id} · ${new Date(message.created_at).toLocaleString()} · ${message.message_id}`;
    const text = document.createElement("p"); text.textContent = message.content;
    const actions = document.createElement("div"); actions.className = "message-actions";
    for (const status of ["DELIVERED", "READ"]) {
      const button = document.createElement("button"); button.className = "secondary"; button.textContent = `Mark ${status.toLowerCase()}`;
      button.onclick = () => run(`Acknowledge ${message.message_id}`, () => invoke("ack-message", { message_id: message.message_id, status }));
      actions.append(button);
    }
    item.append(meta, text, actions); box.append(item);
  }
};

$("connectBtn").onclick = () => run("Connect", async () => {
  projectUrl = $("projectUrl").value.trim().replace(/\/$/, "");
  const anonKey = $("anonKey").value.trim();
  if (!projectUrl || !anonKey) throw new Error("Enter the Supabase project URL and publishable/anon key.");
  supabase = createClient(projectUrl, anonKey);
  const { data: { session } } = await supabase.auth.getSession();
  $("sessionBadge").textContent = session ? "Signed in" : "Connected · signed out";
  return { connected: true, hasSession: !!session };
});
$("signupBtn").onclick = () => run("Sign up", async () => {
  if (!supabase) throw new Error("Connect first.");
  const { data, error } = await supabase.auth.signUp({ email: $("email").value.trim(), password: $("password").value });
  if (error) throw error;
  $("sessionBadge").textContent = data.session ? "Signed in" : "Check email to confirm";
  return { userId: data.user?.id, confirmationEmailSent: !data.session };
});
$("signinBtn").onclick = () => run("Sign in", async () => {
  const { data, error } = await supabase.auth.signInWithPassword({ email: $("email").value.trim(), password: $("password").value });
  if (error) throw error;
  $("sessionBadge").textContent = `Signed in · ${data.user.id}`;
  return { userId: data.user.id };
});
$("signoutBtn").onclick = () => run("Sign out", async () => {
  if (!supabase) throw new Error("Connect first.");
  const { error } = await supabase.auth.signOut(); if (error) throw error;
  $("sessionBadge").textContent = "Signed out"; return "Signed out";
});
$("saveProfileBtn").onclick = () => run("Save profile", async () => {
  const user = await currentUser();
  const username = $("username").value.trim();
  if (!username) throw new Error("Enter a username.");
  const { error } = await supabase.from("profiles").upsert({ user_id: user.id, username }, { onConflict: "user_id" });
  if (error) throw error;
  return { userId: user.id, username };
});
$("createChatBtn").onclick = () => run("Create private chat", async () => {
  const otherUserId = $("otherUserId").value.trim();
  const { data, error } = await supabase.rpc("create_private_chat", { other_user_id: otherUserId });
  if (error) throw error;
  $("chatId").value = data; $("recipientId").value = otherUserId;
  return { chatId: data, members: [await currentUser().then(u => u.id), otherUserId] };
});
$("sendBtn").onclick = () => run("Send message", async () => {
  const chatId = $("chatId").value.trim(), recipientId = $("recipientId").value.trim(), content = $("messageText").value.trim();
  const result = await invoke("send-message", { chat_id: chatId, recipient_id: recipientId, content });
  $("messageText").value = ""; return result;
});
$("pendingBtn").onclick = () => run("Get pending", async () => {
  const result = await invoke("get-pending"); renderMessages(result.messages ?? []); return result;
});
$("clearLogBtn").onclick = () => { $("log").textContent = "Log cleared."; };

const savedUrl = sessionStorage.getItem("supabaseProjectUrl");
if (savedUrl) $("projectUrl").value = savedUrl;
$("projectUrl").addEventListener("change", () => sessionStorage.setItem("supabaseProjectUrl", $("projectUrl").value.trim()));
