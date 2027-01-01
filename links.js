const urlPattern = /https?:\/\/[^\s<>\[\]"`]+/gi;

export function displayLinks(text) {
  return text.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s()]+)\)/gi,
    (_, label, url) => label === url ? url : label + " — " + url);
}

export function individualLinkMessages(message) {
  const text = displayLinks(message);
  const matches = [...text.matchAll(urlPattern)];
  if (matches.length < 2) return [text];
  let start = 0;
  const parts = [];
  for (const match of matches.slice(0, -1)) {
    const end = match.index + match[0].length;
    parts.push(text.slice(start, end).trim());
    start = end;
  }
  parts.push(text.slice(start).trim());
  return parts;
}

export function appendLinkedText(parent, text, appendFormatted) {
  let offset = 0;
  let previewAdded = false;
  for (const match of text.matchAll(urlPattern)) {
    let address = match[0].replace(/[.,!?;:]+$/, "");
    let excess = address.split(")").length - address.split("(").length;
    while (excess-- > 0 && address.endsWith(")")) address = address.slice(0, -1);
    let url;
    try { url = new URL(address); } catch { continue; }
    appendFormatted(parent, text.slice(offset, match.index));
    const link = document.createElement("a");
    link.href = url.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = address;
    const parts = url.pathname.split("/");
    const id = url.hostname === "youtu.be" ? parts[1] :
      ["www.youtube.com", "youtube.com", "m.youtube.com"].includes(url.hostname) ?
        (parts[1] === "watch" ? url.searchParams.get("v") :
          ["shorts", "embed", "live"].includes(parts[1]) ? parts[2] : "") : "";
    if (!previewAdded && /^[\w-]{11}$/.test(id || "")) {
      const img = document.createElement("img");
      img.src = "https://i.ytimg.com/vi/" + id + "/mqdefault.jpg";
      img.alt = "";
      img.loading = "lazy";
      img.referrerPolicy = "no-referrer";
      img.onerror = () => img.remove();
      link.prepend(img);
      previewAdded = true;
    }
    parent.append(link);
    offset = match.index + address.length;
  }
  appendFormatted(parent, text.slice(offset));
}
