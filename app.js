import { appendLinkedText, displayLinks, individualLinkMessages } from "./links.js";
import { createClient } from "./supabase.js";
import { runAgent, services, connect, disconnect, connected } from "./agent.js";
const $ = (id) => document.getElementById(id),
  config = window.APP_CONFIG;
const client = createClient(config.supabaseUrl, config.supabaseAnonKey);
const direct = "local:agent",
  photoMark = "\u2063image:",
  mark = "\u2063\u2063",
  app = document.querySelector(".app");
let user,
  store,
  active,
  editing = false,
  selected = new Set(),
  tab = "Messages",
  busy = false,
  syncing = false,
  syncQueued = false,
  realtimeChannel,
  realtimeConnecting = false,
  toastTimer,
  renderKey = "",
  jobs = new Map(),
  urls = new Map(),
  requests = new Map();
function el(tag, cls = "", text = "") {
  const n = document.createElement(tag);
  n.className = cls;
  n.textContent = text;
  return n;
}
function btn(label, action, cls = "") {
  const b = el("button", cls, label);
  b.type = "button";
  b.onclick = () => guard(action);
  return b;
}
function toast(msg) {
  clearTimeout(toastTimer);
  $("toast").textContent = msg;
  $("toast").classList.add("show");
  toastTimer = setTimeout(() => $("toast").classList.remove("show"), 3800);
}
async function guard(fn) {
  try {
    await fn();
  } catch (e) {
    toast(e.message);
    if ($("setupModal").classList.contains("visible"))
      $("setupError").textContent = e.message;
  }
}
function buzz() {
  navigator.vibrate?.(9);
}
const db = new Promise((ok, no) => {
  let r = indexedDB.open("blackbox-web", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("data");
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
async function disk(key, val) {
  const tx = (await db).transaction(
      "data",
      val === undefined ? "readonly" : "readwrite",
    ),
    t = tx.objectStore("data"),
    r =
      val === undefined
        ? t.get(key)
        : val === null
          ? t.delete(key)
          : t.put(val, key);
  return new Promise((ok, no) => {
    tx.oncomplete = () => ok(r.result);
    tx.onabort = () => no(tx.error);
  });
}
const save = () => disk(user.id, store),
  rows = (id) => (store.messages[id] ??= []),
  now = () => new Date().toISOString(),
  uid = () => crypto.randomUUID();
const agentChat = () => ({
  chat_id: direct,
  other_user_id: direct,
  other_username: store.name,
});
const chat = (id) =>
  id === direct ? agentChat() : store.chats.find((c) => c.chat_id === id);
const bot = (m) =>
  m.content.match(/^([\p{L}\p{N}_]{1,32})\u2063\u2063: ([\s\S]+)/u);
function photo(m) {
  if (!m.content.startsWith(photoMark)) return;
  try {
    const a = JSON.parse(m.content.slice(photoMark.length));
    if (
      a.path.startsWith(m.sender_id + "/" + m.chat_id + "/") &&
      /^[a-f0-9-]+\/[a-f0-9-]+\/[a-f0-9-]+\.jpg$/i.test(a.path)
    )
      return a;
  } catch {}
}
const preview = (m) =>
  !m
    ? ""
    : m.content.startsWith(photoMark)
      ? "Photo"
      : m.content.replace(mark, "");
const time = (m) =>
  new Date(m.created_at).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
function portrait(id) {
  const img = el("img", "portrait");
  img.alt = "";
  img.src =
    id === direct
      ? "assets/agent_avatar.svg"
      : "assets/avatar_" +
        (store.avatars[id] ??= Math.floor(Math.random() * 6)) +
        ".png";
  return img;
}
function modal(mode) {
  $("setupModal").classList.add("visible");
  for (const id of ["authFields", "profileFields", "retrySetup"])
    $(id).hidden = id !== mode;
  $("setupTitle").textContent =
    mode === "authFields"
      ? "Messages"
      : mode === "profileFields"
        ? "Choose your name"
        : "Couldn’t open Messages";
  $("setupCopy").textContent =
    mode === "authFields" ? "Sign in or create an account." : "";
  $("setupError").textContent = "";
}
async function invoke(name, body = {}) {
  const { data, error } = await client.functions.invoke(name, { body });
  if (error) {
    let msg = error.message;
    try {
      msg = (await error.context.json()).error || msg;
    } catch {}
    throw Object.assign(new Error(msg), { status: error.context?.status });
  }
  return data;
}
async function rpc(name, args) {
  const { data, error } = await client.rpc(name, args);
  if (error) throw error;
  return data;
}
async function boot(u) {
  user = u;
  store = (await disk(u.id)) || {
    messages: {},
    chats: [],
    avatars: {},
    drafts: {},
    off: {},
    logs: [],
    name: "Leo",
    instructions:
      "Be concise and helpful. Match the language of the conversation.",
    memory: "",
  };
  if (!store.username) {
    const { data, error } = await client
      .from("profiles")
      .select("username")
      .eq("user_id", u.id)
      .maybeSingle();
    if (error) throw error;
    if (!data) return modal("profileFields");
    store.username = data.username;
  }
  for (const list of Object.values(store.messages))
    for (const m of list) if (m.pending === "posting") m.pending = "uncertain";
  $("setupModal").classList.remove("visible");
  switchTab("Messages");
  await save();
  await subscribeRealtime();
  sync();
  flush();
  const target = new URLSearchParams(location.search).get("chat");
  if (target && chat(target)) openChat(target);
}
async function logout() {
  if (realtimeChannel) {
    const channel = realtimeChannel;
    realtimeChannel = null;
    await client.removeChannel(channel).catch(() => {});
  }
  if (store.push) {
    try {
      await (await import("./push.js")).unregister(config);
    } catch {
      toast("Could not unregister notifications");
    }
  }
  store.notify = store.push = false;
  await save();
  await client.auth.signOut({ scope: "local" });
  location.reload();
}
async function restore() {
  try {
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    if (data.session) await boot(data.session.user);
    else modal("authFields");
  } catch (e) {
    modal("retrySetup");
    $("setupError").textContent = e.message;
  }
}
async function subscribeRealtime() {
  if (realtimeChannel || realtimeConnecting || !user || !store?.username) return;
  realtimeConnecting = true;
  try {
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    if (!data.session) return;
    await client.realtime.setAuth(data.session.access_token);
    realtimeChannel = client
      .channel(`user:${user.id}`, { config: { private: true } })
      .on("broadcast", { event: "changed" }, requestSync)
      .subscribe((status, reason) => {
        if (status === "SUBSCRIBED") requestSync();
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT")
          console.warn("Message socket unavailable", reason);
      });
  } catch (error) {
    console.warn("Message socket unavailable", error);
  } finally {
    realtimeConnecting = false;
  }
}
client.auth.onAuthStateChange((event) => {
  if (event === "SIGNED_OUT" && user) location.reload();
});
for (const id of ["signinBtn", "signupBtn"])
  $(id).onclick = () =>
    guard(async () => {
      const { data, error } = await client.auth[
        id === "signinBtn" ? "signInWithPassword" : "signUp"
      ]({ email: $("email").value.trim(), password: $("password").value });
      if (error) throw error;
      if (!data.session)
        throw Error("Check your email to confirm your account.");
      $("password").value = "";
      await boot(data.user);
    });
$("password").onkeydown = (e) => {
  if (e.key === "Enter") $("signinBtn").click();
};
$("saveProfileBtn").onclick = () =>
  guard(async () => {
    const username = $("username").value.trim();
    if (username.length < 2) throw Error("Enter at least two characters.");
    const { error } = await client
      .from("profiles")
      .insert({ user_id: user.id, username });
    if (error) throw error;
    await boot(user);
  });
$("retrySetup").onclick = restore;
function menu(anchor, ...items) {
  const p = $("popover");
  p.onclick = () => (p.hidden = true);
  p.replaceChildren(...items);
  p.hidden = false;
  const r = anchor.getBoundingClientRect();
  p.style.left =
    Math.max(8, Math.min(innerWidth - p.offsetWidth - 8, r.left)) + "px";
  p.style.top =
    Math.max(
      8,
      r.top > p.offsetHeight + 9 ? r.top - p.offsetHeight - 8 : r.bottom + 8,
    ) + "px";
  p.style.transformOrigin = r.top > p.offsetHeight ? "bottom left" : "top left";
}
document.addEventListener("click", (e) => {
  if (!e.target.closest("#agent,#menu,.bubble,.badge,.clock"))
    $("popover").hidden = true;
});
document.onkeydown = (e) => {
  if (e.key === "Escape") $("popover").hidden = true;
};
function sheet(title, ...items) {
  const d = $("sheet");
  d.replaceChildren(
    el("h3", "", title),
    ...items,
    btn("Cancel", () => d.close()),
  );
  d.showModal();
}
function chooseAvatar(id) {
  if (id === direct) return;
  const grid = el("div", "avatars");
  for (let i = 0; i < 6; i++) {
    let b = btn("", () => {
      store.avatars[id] = i;
      $("sheet").close();
      list();
      heading();
      return save();
    });
    let img = portrait(id);
    img.src = "assets/avatar_" + i + ".png";
    b.append(img);
    b.ariaLabel = "Avatar " + (i + 1);
    grid.append(b);
  }
  sheet("Choose a photo", grid);
}
function list() {
  const box = $("chatList"),
    query = $("searchChats").value.toLowerCase().trim();
  box.replaceChildren();
  const last = (c) => rows(c.chat_id).at(-1);
  for (const c of [...store.chats].sort((a, b) =>
    (last(b)?.created_at || "").localeCompare(last(a)?.created_at || ""),
  )) {
    const id = c.chat_id,
      m = last(c);
    if (store.cleared?.[id] && !m) continue;
    if (![c.other_username, preview(m)].join(" ").toLowerCase().includes(query))
      continue;
    const row = btn(
      "",
      () => {
        if (editing) {
          selected.has(id) ? selected.delete(id) : selected.add(id);
          list();
        } else openChat(id);
      },
      "row" + (id === active ? " active" : ""),
    );
    if (editing)
      row.append(
        el(
          "span",
          selected.has(id) ? "check checked" : "check",
          selected.has(id) ? "✓" : "",
        ),
      );
    const summary = el("div", "summary"),
      line = el("div", "line");
    line.append(el("strong", "", c.other_username));
    if (m)
      line.append(
        el(
          "time",
          "",
          m.created_at.slice(0, 10) === now().slice(0, 10)
            ? time(m)
            : new Date(m.created_at).toLocaleDateString(undefined, {
                month: "short",
                day: "numeric",
              }),
        ),
      );
    summary.append(
      line,
      el("div", "preview", (m?.pending ? "◷ " : "") + preview(m)),
    );
    row.append(portrait(id), summary);
    box.append(row);
  }
  if (!box.children.length)
    box.append(el("p", "hint", query ? "No matches" : "No conversations yet."));
  $("deleteChats").hidden = !editing;
  $("deleteChats").disabled = !selected.size;
  $("newChatBtn").hidden = editing;
  $("editBtn").textContent = editing ? "Done" : "Edit";
}
$("searchChats").oninput = list;
$("editBtn").onclick = () => {
  editing = !editing;
  selected.clear();
  list();
};
$("menu").onclick = () =>
  menu(
    $("menu"),
    btn("Profile", () => switchTab("Profile")),
    btn("Settings", () => switchTab("Settings")),
    btn(
      "Sign out",
      async () => {
        await logout();
      },
      "danger",
    ),
  );
$("private").onclick = () => openChat(direct);
$("newChatBtn").onclick = $("start").onclick = () => {
  switchTab("Messages");
  $("find").hidden = false;
  $("otherUserId").focus();
};
$("cancelNewChat").onclick = () => ($("find").hidden = true);
$("find").onsubmit = (e) => {
  e.preventDefault();
  guard(async () => {
    const name = $("otherUserId").value.trim(),
      existing = store.chats.find(
        (c) => c.other_username.toLowerCase() === name.toLowerCase(),
      );
    let id = existing?.chat_id;
    if (!id) {
      const [peer] = await rpc("find_user_by_username", {
        search_username: name,
      });
      if (!peer) throw Error("Username not found");
      id =
        store.chats.find((c) => c.other_user_id === peer.user_id)?.chat_id ||
        (await rpc("create_private_chat", { other_user_id: peer.user_id }));
      store.chats = await rpc("list_my_private_chats");
      await save();
    }
    $("find").hidden = true;
    $("otherUserId").value = "";
    openChat(id);
  });
};
function heading() {
  if (!active) return;
  $("contact").replaceChildren(portrait(active), chat(active).other_username);
  $("agent").classList.toggle("off", !!store.off[active]);
  $("attach").hidden = active === direct;
  $("refreshBtn").style.visibility = active === direct ? "hidden" : "";
}
function openChat(id) {
  buzz();
  active = id;
  app.classList.add("chat-open");
  $("chat").hidden = true;
  $("empty").hidden = true;
  $("chat").hidden = false;
  heading();
  $("messageText").value = store.drafts[id] || "";
  resize();
  list();
  render(true);
  sync();
}
function back() {
  buzz();
  active = null;
  app.classList.remove("chat-open");
  $("chat").hidden = true;
  $("empty").hidden = false;
  $("thread").replaceChildren();
  list();
}
$("backBtn").onclick = back;
$("contact").onclick = () => chooseAvatar(active);
$("refreshBtn").onclick = () => sync(true);
function apply(ev) {
  const id = ev.chat_id,
    ms = rows(id),
    m = ms.find((x) => x.message_id === ev.message_id);
  if (ev.action === "delete") {
    store.messages[id] = ms.filter((x) =>
      ev.message_id ? x !== m : x.created_at > ev.at,
    );
    if (!ev.message_id) (store.cleared ??= {})[id] = ev.at;
    for (const old of ms)
      if (!store.messages[id].includes(old) && photo(old))
        disk(user.id + photo(old).path, null);
  }
  if (!m) return;
  if (ev.action === "receipt" && m.receipt !== "READ") m.receipt = ev.status;
  if (ev.action === "reaction") (m.reactions ??= {})[ev.actor] = ev.symbol;
}
async function change(id, m, action, extra) {
  const body = {
    chat_id: id,
    peer_id: chat(id).other_user_id,
    message_id: m?.message_id || "",
    action,
    ...extra,
  };
  const local = id === direct || m?.pending;
  apply(
    local
      ? { ...body, actor: user.id, at: now() }
      : await invoke("message-action", body),
  );
  await save();
  list();
  render();
}
function confirmDelete(ids, m) {
  const remove = (scope) => async () => {
    $("sheet").close();
    for (const id of ids) await change(id, m, "delete", { scope });
    if (!m) {
      editing = false;
      selected.clear();
      if (ids.includes(active)) back();
      list();
    }
  };
  const options = [btn("Delete for Me", remove("me"), "danger")];
  if (!ids.includes(direct) && !m?.pending)
    options.push(btn("Delete for Everyone", remove("everyone"), "danger"));
  sheet(m ? "Delete message?" : "Delete selected conversations?", ...options);
}
$("deleteChats").onclick = () => confirmDelete([...selected]);
function actions(anchor, m) {
  const id = active,
    p = $("popover"),
    opts = [];
  if (!m.pending) {
    const bar = el("div", "reactions");
    for (const symbol of ["❤️", "👍", "👎", "😂", "‼️", "❓"])
      bar.append(
        btn(symbol, () =>
          change(id, m, "reaction", {
            symbol: m.reactions?.[user.id] === symbol ? "" : symbol,
          }),
        ),
      );
    opts.push(bar);
  }
  if (!photo(m))
    opts.push(
      btn("Copy", () =>
        navigator.clipboard.writeText(bot(m)?.[2] || m.content),
      ),
    );
  if (m.pending === "uncertain")
    opts.push(
      btn("Review delivery", () =>
        sheet(
          "Retrying may send a duplicate",
          btn("Retry", async () => {
            $("sheet").close();
            m.pending = "queued";
            await save();
            flush();
          }),
        ),
      ),
    );
  if (m.pending === "failed")
    opts.push(
      btn("Retry upload", async () => {
        m.pending = "queued";
        await save();
        flush();
      }),
    );
  if (m.pending !== "posting")
    opts.push(btn("Delete", () => confirmDelete([id], m), "danger"));
  menu(anchor, ...opts);
  p.onclick = () => (p.hidden = true);
}
const endpoint = (a) => "message-photo?path=" + encodeURIComponent(a.path);
async function imageURL(a) {
  if (urls.has(a.path)) return urls.get(a.path);
  const key = user.id + a.path;
  let blob = await disk(key);
  if (!blob) {
    const {
      data: { session },
    } = await client.auth.getSession();
    if (!session) throw Error("Sign in again");
    const res = await fetch(
      config.supabaseUrl + "/functions/v1/" + endpoint(a),
      {
        method: "POST",
        headers: {
          apikey: config.supabaseAnonKey,
          Authorization: "Bearer " + session.access_token,
        },
      },
    );
    if (!res.ok) throw Error("Photo unavailable");
    blob = await res.blob();
    if (
      !(blob instanceof Blob) ||
      blob.type !== "image/jpeg" ||
      blob.size > 512000
    )
      throw Error("Invalid photo");
    await disk(key, blob);
  }
  const url = URL.createObjectURL(blob);
  urls.set(a.path, url);
  return url;
}
async function compress(file) {
  const bitmap = await createImageBitmap(file),
    canvas = document.createElement("canvas"),
    ctx = canvas.getContext("2d");
  try {
    let scale = Math.min(1, 960 / Math.max(bitmap.width, bitmap.height));
    for (let i = 0; i < 12; i++) {
      canvas.width = Math.max(1, Math.floor(bitmap.width * scale));
      canvas.height = Math.max(1, Math.floor(bitmap.height * scale));
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.7, 0.6, 0.5]) {
        const blob = await new Promise((ok) =>
          canvas.toBlob(ok, "image/jpeg", quality),
        );
        if (blob && blob.size <= 150000)
          return { blob, width: canvas.width, height: canvas.height };
      }
      scale *= 0.8;
    }
    throw Error("Cannot compress this photo");
  } finally {
    bitmap.close();
  }
}
$("attach").onclick = () => $("photo").click();
$("photo").onchange = () =>
  guard(async () => {
    const id = active,
      file = $("photo").files[0];
    $("photo").value = "";
    if (!file || id === direct) return;
    const { blob, width, height } = await compress(file),
      path = user.id + "/" + id + "/" + uid() + ".jpg";
    await disk(user.id + path, blob);
    await send(id, photoMark + JSON.stringify({ path, width, height }));
  });
function render(force = false) {
  if (!active) return;
  const t = $("thread"),
    ms = rows(active),
    req = requests.get(active),
    key = JSON.stringify([
      active,
      ms,
      [...(jobs.get(active) || [])].some((j) => j.required),
      req?.label,
    ]);
  if (!force && renderKey === key) return;
  renderKey = key;
  const follow = force || t.scrollHeight - t.scrollTop - t.clientHeight < 60,
    old = t.scrollTop,
    known = new Set(
      [...t.querySelectorAll("[data-id]")].map((n) => n.dataset.id),
    );
  t.replaceChildren();
  if (!ms.length) t.append(el("div", "hint", "Say hello"));
  function speaker(name) {
    const s = el("div", "speaker", name);
    s.prepend(portrait(direct));
    return s;
  }
  ms.forEach((m, i) => {
    const reply = bot(m),
      mine = !reply && m.sender_id === user.id,
      a = photo(m),
      prev = ms[i - 1],
      gap =
        !prev ||
        Date.parse(m.created_at) - Date.parse(prev.created_at) > 900000;
    if (gap)
      t.append(
        el(
          "div",
          "stamp",
          new Date(m.created_at).toLocaleString(undefined, {
            weekday: "short",
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          }),
        ),
      );
    const g = el(
      "div",
      "group" + (mine ? " mine" : "") + (reply ? " bot" : ""),
    );
    g.dataset.id = m.local_id || m.message_id;
    if (!force && !known.has(g.dataset.id)) g.classList.add("fresh");
    if (!gap && !reply && !bot(prev) && prev.sender_id === m.sender_id)
      g.classList.add("joined");
    if (reply) g.append(speaker(reply[1]));
    const b = el("div", "bubble");
    b.tabIndex = 0;
    b.title = time(m);
    g.append(b);
    if (a) {
      b.classList.add("picture");
      const img = el("img");
      img.alt = "Photo";
      img.style.aspectRatio = a.width + "/" + a.height;
      b.append(img);
      imageURL(a)
        .then((url) => {
          img.src = url;
          b.onclick = () => {
            const full = img.cloneNode();
            full.className = "fullphoto";
            sheet("", full);
          };
        })
        .catch(() => {
          b.className = "bubble";
          b.textContent = "Photo unavailable · Retry";
          b.onclick = () => render(true);
        });
    } else {
      const value = displayLinks(reply?.[2] || preview(m));
      if (
        /^[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\uFE0F\u200D\s]+$/u.test(
          value,
        )
      )
        b.classList.add("emoji");
      const re = new RegExp(
        "(?<![\\\\w@.])(@(?:leo|" + store.name + "))(?![\\\\w])",
        "ig",
      );
      function appendText(parent, text) {
        text.split(re).forEach((part, j) =>
          parent.append(j % 2 ? el("b", "", part) : document.createTextNode(part)),
        );
      }
      appendLinkedText(b, value, (parent, segment) => {
        const styles = /(`|\*{1,3}|(?<!\w)_{1,3}|~~)(?!\s)([^\n]+?)(?<!\s)\1(?!_)/g;
        let offset = 0;
        for (const match of segment.matchAll(styles)) {
          appendText(parent, segment.slice(offset, match.index));
          const marker = match[1];
          const tag = marker === "`" ? "code" : marker === "~~" ? "del" :
            marker.length === 1 ? "em" : "strong";
          const node = el(tag);
          const inner = marker.length === 3 ? el("em") : node;
          appendText(inner, match[2]);
          if (inner !== node) node.append(inner);
          parent.append(node);
          offset = match.index + match[0].length;
        }
        appendText(parent, segment.slice(offset));
      });
    }
    let timer,
      held = false;
    b.onpointerdown = (e) => {
      if (e.button !== 0) return;
      held = false;
      timer = setTimeout(() => {
        held = true;
        buzz();
        actions(b, m);
      }, 480);
    };
    b.onpointerup =
      b.onpointercancel =
      b.onpointerleave =
        () => clearTimeout(timer);
    b.addEventListener(
      "click",
      (e) => {
        if (held) {
          e.preventDefault();
          e.stopImmediatePropagation();
          held = false;
        }
      },
      true,
    );
    b.oncontextmenu = (e) => {
      e.preventDefault();
      clearTimeout(timer);
      actions(b, m);
    };
    b.onkeydown = (e) => {
      if (e.key === "Enter" && e.target === b) actions(b, m);
    };
    const symbols = Object.values(m.reactions || {}).join("");
    if (symbols) {
      g.classList.add("reacted");
      g.append(btn(symbols, (e) => actions(b, m), "badge"));
    }
    if (m.pending) {
      g.classList.add("queued");
      g.append(
        btn(
          ["failed", "uncertain"].includes(m.pending) ? "⚠" : "◷",
          () => actions(b, m),
          "clock",
        ),
      );
    }
    t.append(g);
    if (i === ms.length - 1 && mine && !m.pending && active !== direct) {
      const tick = el(
        "div",
        "receipt" + (m.receipt === "READ" ? " read" : ""),
        "✓",
      );
      tick.title = m.receipt || "Sent";
      t.append(tick);
    }
  });
  if ([...(jobs.get(active) || [])].some((j) => j.required)) {
    const row = el("div", "group bot");
    row.append(speaker(store.name), el("div", "bubble typing", "•••"));
    t.append(row);
  }
  if (req) {
    const card = el("div", "card");
    card.append(
      el("strong", "", "Connect " + req.label),
      el("p", "", req.reason),
      btn("Connect", req.accept),
      btn("Skip for now", req.skip),
    );
    t.append(card);
  }
  t.scrollTop = follow ? t.scrollHeight : old;
}
function resize() {
  const input = $("messageText");
  input.style.height = "auto";
  input.style.height = input.scrollHeight + "px";
  $("sendBtn").disabled = !input.value.trim();
}
$("messageText").oninput = () => {
  resize();
  store.drafts[active] = $("messageText").value;
  guard(save);
};
$("messageText").onkeydown = (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $("composer").requestSubmit();
  }
};
$("composer").onsubmit = (e) => {
  e.preventDefault();
  const value = $("messageText").value.replaceAll("\u2063", "").trim();
  if (!value) return;
  const id = active;
  delete store.drafts[id];
  $("messageText").value = "";
  resize();
  guard(async () => {
    try {
      await send(id, value);
    } catch (e) {
      store.drafts[id] = value;
      if (active === id && !$("messageText").value) {
        $("messageText").value = value;
        resize();
      }
      throw e;
    }
  });
};
async function send(id, content) {
  const m = {
    chat_id: id,
    message_id: uid(),
    sender_id: user.id,
    recipient_id: chat(id).other_user_id,
    created_at: now(),
    content,
    pending: id === direct ? false : "queued",
  };
  const ms = rows(id);
  ms.push(m);
  try {
    await save();
  } catch (e) {
    const index = ms.indexOf(m);
    if (index >= 0) ms.splice(index, 1);
    throw e;
  }
  list();
  render();
  if (id === active) $("thread").scrollTop = $("thread").scrollHeight;
  flush();
  observe(m);
}
async function flush() {
  if (busy || !navigator.onLine || !store) return;
  busy = true;
  try {
    for (const ms of Object.values(store.messages))
      for (const m of [...ms]) {
        if (!m.pending || m.pending === "failed") continue;
        if (m.pending !== "queued") break;
        const a = photo(m);
        if (a) {
          try {
            const blob = await disk(user.id + a.path);
            if (!blob) throw Error("Missing photo");
            const { error } = await client.functions.invoke(endpoint(a), {
              body: blob,
              headers: { "Content-Type": "image/jpeg" },
            });
            if (error)
              throw Object.assign(error, { status: error.context?.status });
          } catch (e) {
            if (e.status && e.status < 500 && ![401, 429].includes(e.status)) {
              m.pending = "failed";
              toast("Photo upload failed · Tap ⚠ to retry");
            }
            continue;
          }
        }
        if (!rows(m.chat_id).includes(m)) continue;
        m.pending = "posting";
        await save();
        try {
          const { message } = await invoke("send-message", {
            chat_id: m.chat_id,
            recipient_id: m.recipient_id,
            content: m.content,
          });
          m.local_id = m.message_id;
          m.message_id = message.message_id;
          m.pending = false;
        } catch (e) {
          m.pending = [401, 429].includes(e.status) ? "queued" : "uncertain";
          toast("Message pending · Tap the clock to review");
          break;
        } finally {
          await save();
          render();
        }
      }
  } finally {
    busy = false;
    await save();
    render();
    list();
  }
}
function requestSync() {
  if (syncing) syncQueued = true;
  else sync();
}
async function sync(loud = false) {
  if (!user || !store?.username || !navigator.onLine) return;
  if (syncing) return;
  syncing = true;
  try {
    const all = Object.values(store.messages)
      .flat()
      .filter((m) => m.recipient_id === user.id && m.chat_id !== direct);
    const t = $("thread"),
      visible =
        document.hasFocus() &&
        t.getClientRects().length &&
        t.scrollHeight - t.scrollTop - t.clientHeight < 50;
    const [chats, batch] = await Promise.all([
      rpc("list_my_private_chats"),
      invoke("get-pending", {
        saved: all.map((m) => m.message_id),
        read_ids: visible
          ? all.filter((m) => m.chat_id === active).map((m) => m.message_id)
          : [],
      }),
    ]);
    store.chats = chats;
    const fresh = [];
    for (const m of batch.messages) {
      const ms = rows(m.chat_id);
      if (!ms.some((x) => x.message_id === m.message_id)) {
        ms.push(m);
        fresh.push(m);
      }
    }
    for (const ev of batch.changes || []) apply(ev);
    for (const ms of Object.values(store.messages))
      ms.sort((a, b) => a.created_at.localeCompare(b.created_at));
    await save();
    list();
    render();
    for (const m of fresh)
      invoke("ack-message", { message_id: m.message_id, status: "DELIVERED" })
        .catch((error) => console.warn("Delivery acknowledgement failed", error));
    for (const m of fresh)
      if (rows(m.chat_id).includes(m)) {
        const a = photo(m);
        if (a) imageURL(a).catch(() => {});
        else observe(m);
        if (
          document.hidden &&
          store.notify &&
          !store.push &&
          window.Notification &&
          Notification.permission === "granted"
        )
          new Notification("Messages", { body: "New message", tag: m.chat_id });
      }
  } catch (e) {
    if (loud) toast(e.message);
  } finally {
    syncing = false;
    if (syncQueued) {
      syncQueued = false;
      sync();
    }
  }
}
$("agent").onclick = () => {
  buzz();
  const id = active,
    on = !store.off[id];
  const toggle = btn(
    on ? "Turn off agent" : "Turn on agent",
    async () => {
      store.off[id] = on;
      if (on) for (const ctrl of jobs.get(id) || []) ctrl.abort();
      heading();
      render();
      await save();
    },
    on ? "danger" : "",
  );
  menu(
    $("agent"),
    toggle,
    ...(on ? [btn("Chat with me", () => openChat(direct))] : []),
  );
};
function ask(id, service, reason, signal) {
  if (store.disabled?.[service]) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      requests.delete(id);
      render();
      resolve();
    };
    signal.addEventListener("abort", finish, { once: true });
    requests.set(id, {
      label: services[service].label,
      reason,
      accept: async () => {
        try {
          await connect(service, signal);
        } finally {
          finish();
        }
      },
      skip: finish,
    });
    render();
  });
}
let queue = Promise.resolve();
function observe(m) {
  const id = m.chat_id;
  if (store.off[id] || bot(m) || m.content.startsWith(photoMark)) return;
  const owner = m.sender_id === user.id,
    privateChat = id === direct;
  const required =
    privateChat ||
    new RegExp("(?<![\\\\w@.])@(?:leo|" + store.name + ")(?!\\\\w)", "i").test(
      m.content,
    );
  if (!required && !window.LanguageModel) return;
  const controller = new AbortController();
  if (!jobs.has(id)) jobs.set(id, new Set());
  jobs.get(id).add(controller);
  controller.required = required;
  render();
  queue = queue
    .then(async () => {
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(180000),
      ]);
      const record = { date: now(), events: [] },
        log = (kind, value) =>
          record.events.push({
            kind,
            value: value.replace(/Bearer\s+\S+|ya29\.\S+/gi, "[hidden]"),
          });
      try {
        const ms = rows(id),
          index = ms.indexOf(m);
        if (signal.aborted || store.off[id] || index < 0) return;
        const conversation = ms
          .slice(0, index + 1)
          .filter((x) => !x.content.startsWith(photoMark))
          .slice(-10)
          .map((x) => ({
            from:
              bot(x)?.[1] ||
              (x.sender_id === user.id ? "owner" : "participant"),
            text: bot(x)?.[2] || x.content,
            at: x.created_at,
          }));
        const replies = (await runAgent({
          conversation,
          profile: store,
          required,
          owner,
          privateChat,
          ask: (...args) => ask(id, ...args),
          signal,
          log,
        })).flatMap(individualLinkMessages);
        signal.throwIfAborted();
        if (replies.some(reply => reply.length > 9900 || /Bearer\s+|ya29\./i.test(reply)))
          throw Error("Reply blocked");
        for (const reply of replies) {
          signal.throwIfAborted();
          if (store.off[id] || !rows(id).includes(m)) break;
          await send(id, store.name + mark + ": " + reply);
        }
        record.status = replies.length ? "Finished" : "Stayed silent";
      } catch (e) {
        record.status = controller.signal.aborted ? "Cancelled" : "Stopped";
        log(record.status, e.message);
        if (required && !controller.signal.aborted) toast(e.message);
      } finally {
        jobs.get(id).delete(controller);
        if (record.status) {
          store.logs.unshift(record);
          store.logs.length = Math.min(store.logs.length, 50);
        }
        render();
        await save();
      }
    })
    .catch((e) => toast(e.message));
}
function switchTab(next) {
  if (next !== tab) buzz();
  tab = next;
  document
    .querySelectorAll("[data-tab]")
    .forEach((b) => b.classList.toggle("selected", b.dataset.tab === tab));
  $("home").hidden = tab !== "Messages";
  const page = $("page");
  page.hidden = tab === "Messages";
  page.replaceChildren(el("h1", "", tab));
  if (tab === "Messages") {
    list();
    return;
  }
  if (tab === "Profile") {
    page.append(el("strong", "", store.username), el("p", "hint", user.email));
    const fields = {};
    for (const [key, label] of [
      ["name", "Agent name"],
      ["instructions", "agent.md"],
      ["memory", "memory.md"],
    ]) {
      const group = el("label", "", label),
        input = el(key === "name" ? "input" : "textarea");
      input.value = store[key];
      fields[key] = input;
      group.append(input);
      page.append(group);
    }
    page.append(
      btn(
        "Save changes",
        async () => {
          if (!/^[\p{L}\p{N}_]{1,32}$/u.test(fields.name.value.trim()))
            throw Error("Use 1–32 letters, numbers or underscores.");
          for (const k in fields) store[k] = fields[k].value.trim();
          await save();
          heading();
          toast("Saved on this device");
        },
        "primary full",
      ),
    );
    return;
  }
  function section(title) {
    page.replaceChildren(
      btn("‹ Settings", () => switchTab("Settings")),
      el("h1", "", title),
    );
  }
  function connectors() {
    section("Connector Manager");
    for (const [id, service] of Object.entries(services)) {
      const card = el("div", "card"),
        on = connected(id);
      card.append(
        el("strong", "", service.label),
        el("p", "preview", on ? "Connected" : "Not connected"),
        btn(
          on ? "Disconnect" : "Connect",
          async () => {
            if (on) disconnect(id);
            else await connect(id);
            (store.disabled ??= {})[id] = on;
            await save();
            connectors();
          },
          on ? "danger" : "",
        ),
      );
      page.append(card);
    }
  }
  function logs() {
    section("Runtime logs");
    page.append(
      el(
        "p",
        "hint",
        "The last 50 runs may contain private messages, instructions and tool results. Stored in this browser.",
      ),
    );
    if (!store.logs.length) page.append(el("p", "hint", "No runs yet."));
    for (const run of store.logs) {
      const card = el("details", "card");
      card.append(
        el(
          "summary",
          "",
          run.status + " · " + new Date(run.date).toLocaleString(),
        ),
      );
      for (const event of run.events) {
        const step = el("details");
        step.append(el("summary", "", event.kind), el("pre", "", event.value));
        card.append(step);
      }
      page.append(card);
    }
    page.append(
      btn(
        "Clear logs",
        () =>
          sheet(
            "Clear runtime logs?",
            btn(
              "Clear",
              async () => {
                store.logs = [];
                await save();
                $("sheet").close();
                logs();
              },
              "danger",
            ),
          ),
        "danger",
      ),
    );
  }
  const group = el("div", "card");
  group.append(
    btn("Connector Manager   ›", connectors),
    btn("Runtime logs   ›", logs),
    btn(
      store.notify ? "Disable notifications" : "Enable notifications",
      async () => {
        if (!window.Notification)
          throw Error("Notifications are unavailable in this browser.");
        const enable =
          !store.notify &&
          (await Notification.requestPermission()) === "granted";
        if (
          config.firebase &&
          config.vapidKey &&
          "serviceWorker" in navigator
        ) {
          const push = await import("./push.js");
          if (enable) {
            const token = await push.register(config);
            await invoke("push-device", { token });
          } else await push.unregister(config);
          store.push = enable;
        }
        store.notify = enable;
        await save();
        switchTab("Settings");
      },
    ),
    btn(
      "Sign out",
      async () => {
        await logout();
      },
      "danger",
    ),
  );
  page.append(
    group,
    el(
      "p",
      "hint",
      window.LanguageModel
        ? "On-device agent · " + store.name
        : "On-device AI is unavailable in this browser.",
    ),
  );
}
for (const b of document.querySelectorAll("[data-tab]"))
  b.onclick = () => switchTab(b.dataset.tab);
function poll() {
  if (store?.username) {
    subscribeRealtime();
    sync();
    flush();
  }
}
window.addEventListener("online", poll);
window.addEventListener("focus", poll);
setInterval(poll, 30000);
if (config.googleClientId) {
  const script = el("script");
  script.src = "https://accounts.google.com/gsi/client";
  document.head.append(script);
}
restore();

if ("serviceWorker" in navigator)
  navigator.serviceWorker
    .register("./worker.js")
    .catch(() => toast("Offline startup is unavailable."));
