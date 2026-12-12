const API_URL = location.protocol === "file:" ? "http://localhost:8000" : "";

const chat = document.getElementById("chat");
const hero = document.getElementById("hero");
const form = document.getElementById("form");
const input = document.getElementById("input");
const sendBtn = document.getElementById("send");

const esc = s => s.replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const inline = s => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/`(.+?)`/g, "<code>$1</code>");

// tiny markdown renderer: headings, bullets, bold, code, paragraphs
function markdown(text) {
  let html = "", inList = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const item = line.match(/^(?:[-*•]|\d+\.)\s+(.*)/);
    if (item) {
      if (!inList) { html += "<ul>"; inList = true; }
      html += `<li>${inline(item[1])}</li>`;
      continue;
    }
    if (inList) { html += "</ul>"; inList = false; }
    if (!line) continue;
    const h = line.match(/^#{1,4}\s+(.*)/);
    html += h ? `<h4>${inline(h[1])}</h4>` : `<p>${inline(line)}</p>`;
  }
  return html + (inList ? "</ul>" : "");
}

function scrollDown() { chat.scrollTop = chat.scrollHeight; }

function addMessage(role, text, tools = []) {
  const el = document.createElement("div");
  el.className = `msg ${role === "user" ? "user" : "bot"}${role === "error" ? " error" : ""}`;
  if (role === "bot") {
    el.innerHTML = markdown(text);
    if (tools.length) {
      const labels = { graph_tool: "Knowledge graph", vector_tool: "Plot search" };
      const row = document.createElement("div");
      row.className = "tools";
      [...new Set(tools)].forEach(t => {
        const s = document.createElement("span");
        s.textContent = labels[t] || t;
        row.appendChild(s);
      });
      el.appendChild(row);
    }
  } else {
    el.textContent = text;
  }
  chat.appendChild(el);
  scrollDown();
  return el;
}

function showTyping() {
  const el = document.createElement("div");
  el.className = "msg bot typing";
  el.innerHTML = "<i></i><i></i><i></i>";
  chat.appendChild(el);
  scrollDown();
  return el;
}

async function send(text) {
  text = text.trim();
  if (!text || sendBtn.disabled) return;
  hero.hidden = true;
  addMessage("user", text);
  input.value = "";
  resize();
  sendBtn.disabled = true;
  const typing = showTyping();
  try {
    const res = await fetch(`${API_URL}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: text })
    });
    if (!res.ok) throw new Error(`Server returned ${res.status}`);
    const data = await res.json();
    typing.remove();
    addMessage("bot", data.reply || "No answer was returned.", data.tools || []);
  } catch (err) {
    typing.remove();
    addMessage("error", "Can't reach the chatbot server. Start it with `uvicorn api:app --reload`, then send your message again.");
  } finally {
    sendBtn.disabled = false;
    input.focus();
  }
}

function resize() {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 160) + "px";
}

form.addEventListener("submit", e => { e.preventDefault(); send(input.value); });
input.addEventListener("input", resize);
input.addEventListener("keydown", e => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(input.value); }
});
document.querySelectorAll(".suggest button").forEach(b =>
  b.addEventListener("click", () => send(b.textContent)));

document.getElementById("clear").addEventListener("click", async () => {
  chat.querySelectorAll(".msg").forEach(m => m.remove());
  hero.hidden = false;
  try { await fetch(`${API_URL}/reset`, { method: "POST" }); } catch (_) {}
});
input.focus();
