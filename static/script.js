/* =========================================================
   CINEGRAPH — PHASE 2 FRONTEND
   FastAPI + Gemini + Neo4j + Pinecone
========================================================= */

const API_URL = location.protocol === "file:" ? "http://localhost:8000" : "";

const $ = id => document.getElementById(id);
const root = document.documentElement;

const chatEl = $("chat");
const hero = $("hero");
const input = $("input");
const sendBtn = $("send");
const listEl = $("list");

const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const REEL = `
<svg viewBox="0 0 32 32" aria-hidden="true">
  <g fill="#fff">
    <circle cx="16" cy="16" r="2.6"/>
    <circle cx="24" cy="16" r="3"/>
    <circle cx="18.47" cy="23.61" r="3"/>
    <circle cx="9.53" cy="20.7" r="3"/>
    <circle cx="9.53" cy="11.3" r="3"/>
    <circle cx="18.47" cy="8.39" r="3"/>
  </g>
</svg>`;

document.querySelectorAll("[data-reel]").forEach(el => {
  el.classList.add("reel");
  el.innerHTML = REEL;
});

/* ==================== THEME ==================== */

function setTheme(theme) {
  const safeTheme = theme === "light" ? "light" : "dark";
  root.dataset.theme = safeTheme;

  const button = $("theme");

  if (button) {
    button.textContent = safeTheme === "dark"
      ? "☀ Switch to light appearance"
      : "☾ Switch to dark appearance";

    button.setAttribute(
      "aria-label",
      safeTheme === "dark"
        ? "Switch to light appearance"
        : "Switch to dark appearance"
    );

    button.setAttribute("aria-pressed", String(safeTheme === "dark"));
  }

  try {
    localStorage.setItem("cg-theme", safeTheme);
  } catch (_) {}
}

let savedTheme = "dark";

try {
  savedTheme = localStorage.getItem("cg-theme") ||
    (window.matchMedia("(prefers-color-scheme: light)").matches
      ? "light" : "dark");
} catch (_) {}

setTheme(root.dataset.theme || savedTheme);

$("theme")?.addEventListener("click", () => {
  setTheme(root.dataset.theme === "dark" ? "light" : "dark");
});

/* ==================== HELPERS ==================== */

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[char]));
}

function formatInline(value) {
  return escapeHTML(value)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/`(.+?)`/g, "<code>$1</code>");
}

/* Safe Markdown renderer */

function markdown(text) {
  const lines = String(text || "").split(/\r?\n/);

  let html = "";
  let inList = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (!line) {
      if (inList) {
        html += "</ul>";
        inList = false;
      }
      continue;
    }

    const listMatch = line.match(/^(?:[-*•]|\d+\.)\s+(.+)$/);

    if (listMatch) {
      if (!inList) {
        html += "<ul>";
        inList = true;
      }

      html += `<li>${formatInline(listMatch[1])}</li>`;
      continue;
    }

    if (inList) {
      html += "</ul>";
      inList = false;
    }

    const headingMatch = line.match(/^#{1,4}\s+(.+)$/);

    if (headingMatch) {
      html += `<h4>${formatInline(headingMatch[1])}</h4>`;
    } else {
      html += `<p>${formatInline(line)}</p>`;
    }
  }

  if (inList) html += "</ul>";

  return html;
}

let restoringChat = false;

function scrollDown() {
    if (restoringChat) return;

    chatEl.scrollTo({
        top: chatEl.scrollHeight,
        behavior: calm ? "instant" : "smooth"
    });
}

let toastTimer;

function toast(message) {
  const el = $("toast");
  if (!el) return;

  el.textContent = message;
  el.classList.add("show");

  clearTimeout(toastTimer);

  toastTimer = setTimeout(() => {
    el.classList.remove("show");
  }, 1800);
}

function friendlyError(message) {
  if (/failed to fetch|networkerror|load failed/i.test(message)) {
    return "Can't reach the server. Check that FastAPI is running, then try again.";
  }

  if (/429|quota|exhausted|rate limit/i.test(message)) {
    return "The AI service is rate-limited right now. Please wait a little and retry.";
  }

  return `Something went wrong: ${String(message).slice(0, 240)}`;
}

function makeId() {
  return (window.crypto && crypto.randomUUID)
    ? crypto.randomUUID()
    : `chat-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/* ==================== CHAT STORAGE ==================== */

let chats = [];
let current = null;

try {
  const stored = JSON.parse(localStorage.getItem("cg-chats") || "[]");
  chats = Array.isArray(stored) ? stored : [];
} catch (_) {
  chats = [];
}

chats = chats
  .filter(chat => chat && typeof chat === "object")
  .map(chat => ({
    id: String(chat.id || makeId()),
    title: String(chat.title || "New chat"),
    messages: Array.isArray(chat.messages)
      ? chat.messages.filter(message =>
          message && ["user", "bot"].includes(message.role)
        )
      : []
  }));

function saveChats() {
  try {
    localStorage.setItem("cg-chats", JSON.stringify(chats));
  } catch (_) {
    toast("Browser storage is full; this chat may not be saved.");
  }
}

function closeSidebar() {
  $("side")?.classList.remove("open");
  $("scrim")?.classList.remove("open");
}

function newChat() {
  const emptyChat = chats.find(chat => chat.messages.length === 0);

  if (emptyChat) {
    current = emptyChat;
  } else {
    current = {
      id: makeId(),
      title: "New chat",
      messages: []
    };

    chats.unshift(current);
    saveChats();
  }

  renderAll();
  closeSidebar();
  input?.focus();
}

function selectChat(id) {
  current = chats.find(chat => chat.id === id) || chats[0] || null;

  if (!current) return newChat();

  renderAll();
  closeSidebar();
}

async function deleteChat(id) {
  try {
    await fetch(`${API_URL}/reset`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        session_id: id
      })
    });
  } catch (_) {}

  chats = chats.filter(chat => chat.id !== id);
  saveChats();

  if (!chats.length) {
    current = null;
    newChat();
    return;
  }

  if (current?.id === id) {
    current = chats[0];
  }

  renderAll();
}

function renderChatList() {
  listEl.innerHTML = "";

  chats.forEach(chat => {
    const item = document.createElement("div");

    item.className =
      "item" + (chat.id === current?.id ? " active" : "");

    item.setAttribute("role", "button");
    item.setAttribute("tabindex", "0");

    const title = document.createElement("span");
    title.textContent = chat.title || "New chat";

    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `Delete ${chat.title || "chat"}`);

    remove.addEventListener("click", event => {
      event.stopPropagation();
      deleteChat(chat.id);
    });

    item.append(title, remove);

    item.addEventListener("click", () => selectChat(chat.id));

    item.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        selectChat(chat.id);
      }
    });

    listEl.appendChild(item);
  });
}

function renderAll() {
    if (!current) {
        hero.hidden = false;
        renderChatList();

        chatEl.querySelectorAll(".row").forEach(row => row.remove());
        return;
    }

    renderChatList();

    chatEl.querySelectorAll(".row").forEach(row => row.remove());

    hero.hidden = current.messages.length > 0;

    // Restore previous messages without automatic scrolling
    restoringChat = true;

    try {
        current.messages.forEach(message => {
            addRow(
                message.role,
                message.text,
                message.tools || [],
                false,
                null,
                message.movies || []
            );
        });
    } finally {
        restoringChat = false;
    }
}
/* ==================== MOVIE CARDS ==================== */

function renderMovies(container, movies) {
  if (!Array.isArray(movies) || !movies.length) return;

  const grid = document.createElement("div");
  grid.className = "movie-grid";

  movies.forEach(movie => {
    if (!movie || typeof movie !== "object") return;

    const card = document.createElement("article");
    card.className = "movie-card";

    const poster = document.createElement("div");
    poster.className = "movie-poster";
    poster.textContent = "🎬";

    const posterURL = typeof movie.poster_url === "string"
      ? movie.poster_url
      : "";

    if (/^https?:\/\//i.test(posterURL)) {
      const image = document.createElement("img");

      image.src = posterURL;
      image.alt = `${movie.title || "Movie"} poster`;
      image.loading = "lazy";
      image.referrerPolicy = "no-referrer";

      image.onerror = () => {
        image.remove();
        poster.textContent = "🎬";
      };

      poster.textContent = "";
      poster.appendChild(image);
    }

    const details = document.createElement("div");
    details.className = "movie-details";

    const title = document.createElement("h4");
    title.textContent = movie.title || "Untitled movie";

    const info = document.createElement("p");

    info.textContent = [
      movie.year,
      movie.genre
    ].filter(value =>
      value !== undefined && value !== null && value !== ""
    ).join(" • ");

    details.append(title, info);

    if (movie.overview) {
      const overview = document.createElement("p");
      overview.className = "movie-overview";
      overview.textContent = movie.overview;
      details.appendChild(overview);
    }

    card.append(poster, details);
    grid.appendChild(card);
  });

  if (grid.children.length) {
    container.appendChild(grid);
  }
}

/* ==================== COPY FUNCTION ==================== */

function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(text);
  }

  const temp = document.createElement("textarea");

  temp.value = text;
  temp.style.position = "fixed";
  temp.style.opacity = "0";

  document.body.appendChild(temp);
  temp.select();

  try {
    document.execCommand("copy");
    temp.remove();
    return Promise.resolve();
  } catch (error) {
    temp.remove();
    return Promise.reject(error);
  }
}

/* ==================== SOURCE BADGES ==================== */

function addToolBadges(meta, tools) {
  if (!Array.isArray(tools)) return;

  const labels = {
    graph_tool: "◈ Knowledge Graph",
    neo4j: "◈ Neo4j",
    vector_tool: "⌕ Pinecone Search",
    pinecone: "⌕ Pinecone",
    vector_tool_with_score: "⌕ Plot Search"
  };

  const seen = new Set();

  tools.forEach(tool => {
    const name = typeof tool === "string"
      ? tool
      : (tool?.name || tool?.tool || tool?.type || "");

    if (!name || seen.has(name)) return;

    seen.add(name);

    const badge = document.createElement("span");
    badge.className = "tool-badge";
    badge.textContent = labels[name] || name.replaceAll("_", " ");

    meta.appendChild(badge);
  });
}

/* ==================== MESSAGE ROWS ==================== */

function reveal(bubble, text, done) {
  if (calm) {
    bubble.innerHTML = markdown(text);
    return done();
  }

  const parts = text.split(/(\s+)/);
  let i = 0;

  const tick = () => {
    i += 4;

    bubble.innerHTML = markdown(
      parts.slice(0, i).join("")
    );

    scrollDown();

    if (i < parts.length) {
      setTimeout(tick, 22);
    } else {
      done();
    }
  };

  tick();
}

function addRow(
  role,
  text,
  tools = [],
  animate = false,
  retryText = null,
  movies = []
) {
  const row = document.createElement("div");

  row.className =
    "row " +
    (role === "user" ? "user" : "bot") +
    (role === "error" ? " error" : "");

  /* USER MESSAGE */

  if (role === "user") {
    const bubble = document.createElement("div");

    bubble.className = "bubble";
    bubble.textContent = text;

    const avatar = document.createElement("span");

    avatar.className = "avatar user-avatar";
    avatar.textContent = "You";
    avatar.setAttribute("aria-label", "You");

    row.append(bubble, avatar);
  }

  /* AI MESSAGE */

  else {
    const avatar = document.createElement("span");

    avatar.className = "avatar assistant-avatar reel";
    avatar.innerHTML = REEL;
    avatar.setAttribute("aria-label", "CineGraph assistant");

    const col = document.createElement("div");
    col.className = "col";

    const bubble = document.createElement("div");
    bubble.className = "bubble";

    const meta = document.createElement("div");
    meta.className = "meta";

    col.append(bubble, meta);
    row.append(avatar, col);

    /* ERROR MESSAGE */

    if (role === "error") {
      bubble.textContent = text;

      const retry = document.createElement("button");

      retry.className = "retry";
      retry.type = "button";
      retry.textContent = "↻ Retry";

      retry.addEventListener("click", () => {
        row.remove();

        if (current?.messages.at(-1)?.role === "user") {
          send(
            retryText || current.messages.at(-1).text,
            { retry: true }
          );
        }
      });

      bubble.appendChild(document.createElement("br"));
      bubble.appendChild(retry);
    }

    /* NORMAL AI RESPONSE */

    else {
      const finish = () => {
        bubble.innerHTML = markdown(text);

        /* Copy */

        const copy = document.createElement("button");

        copy.type = "button";
        copy.textContent = "Copy";

        copy.addEventListener("click", () => {
          copyText(text)
            .then(() => toast("Answer copied!"))
            .catch(() => toast("Could not copy answer"));
        });

        /* Regenerate */

        const regenerate = document.createElement("button");

        regenerate.type = "button";
        regenerate.textContent = "↻ Regenerate";
        regenerate.addEventListener("click", regenerateLast);

        meta.append(copy, regenerate);

        /* Neo4j / Pinecone badges */

        addToolBadges(meta, tools);

        /* Movie cards whenever relevant movies are retrieved */

        renderMovies(col, movies);

        scrollDown();
      };

      if (animate) {
        reveal(bubble, text, finish);
      } else {
        finish();
      }
    }
  }

  chatEl.appendChild(row);
  scrollDown();
}

/* ==================== AI THINKING ANIMATION ==================== */

function showTyping() {
  const row = document.createElement("div");

  row.className = "row bot";

  row.innerHTML = `
    <span class="avatar assistant-avatar reel spin">
      ${REEL}
    </span>

    <div class="col">
      <div class="bubble thinking-bubble">

        <div class="thinking-title">
          <span class="thinking-dot"></span>
          CineGraph is thinking
        </div>

        <div class="dots">
          <i></i>
          <i></i>
          <i></i>
        </div>

        <p class="thinking-label">
          Exploring movie connections...
        </p>

        <p class="wake" hidden>
          The server may be starting up.
          Please wait a moment.
        </p>

      </div>
    </div>
  `;

  chatEl.appendChild(row);
  scrollDown();

  const statuses = [
    "Exploring movie connections...",
    "Searching the knowledge graph...",
    "Retrieving relevant movie information...",
    "Preparing your answer..."
  ];

  let index = 0;

  const label = row.querySelector(".thinking-label");

  const interval = setInterval(() => {
    if (!row.isConnected) {
      clearInterval(interval);
      return;
    }

    index = (index + 1) % statuses.length;
    label.textContent = statuses[index];

  }, 2200);

  const wakeTimer = setTimeout(() => {
    const wake = row.querySelector(".wake");

    if (row.isConnected && wake) {
      wake.hidden = false;
    }
  }, 7000);

  return {
    element: row,

    remove() {
      clearInterval(interval);
      clearTimeout(wakeTimer);
      row.remove();
    }
  };
}

/* ==================== SEND MESSAGE ==================== */

async function send(text, options = {}) {
  text = String(text || "").trim();

  if (!text || sendBtn.disabled || !current) return;

  const chat = current;

  const isRegenerate = options.regenerate === true;
  const isRetry = options.retry === true;

  hero.hidden = true;

  if (!isRegenerate && !isRetry) {
    chat.messages.push({
      role: "user",
      text
    });

    if (chat.title === "New chat") {
      chat.title = text.slice(0, 42);
    }

    saveChats();
    renderChatList();

    addRow("user", text);
  }

  input.value = "";
  resizeInput();

  sendBtn.disabled = true;

  const typing = showTyping();

  try {
    const response = await fetch(`${API_URL}/chat`, {
      method: "POST",

      headers: {
        "Content-Type": "application/json"
      },

      body: JSON.stringify({
        message: text,
        session_id: chat.id
      })
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(
        data.detail || `Server returned ${response.status}`
      );
    }

    const reply = data.reply || "No answer was returned.";
    const tools = Array.isArray(data.tools) ? data.tools : [];
    const movies = Array.isArray(data.movies) ? data.movies : [];

    chat.messages.push({
      role: "bot",
      text: reply,
      tools,
      movies
    });

    saveChats();

    typing.remove();

    if (current === chat) {
      addRow("bot", reply, tools, true, null, movies);
    }

  } catch (error) {
    typing.remove();

    if (current?.id === chat.id) {
      addRow(
        "error",
        friendlyError(error.message),
        [],
        false,
        text
      );
    }

  } finally {
    sendBtn.disabled = false;
    input.focus();
  }
}

/* ==================== REGENERATE ANSWER ==================== */

function regenerateLast() {
  if (sendBtn.disabled || !current) return;

  const lastUserIndex = current.messages
    .map(message => message.role)
    .lastIndexOf("user");

  if (lastUserIndex === -1) {
    toast("No previous question found");
    return;
  }

  const question = current.messages[lastUserIndex].text;

  current.messages = current.messages.slice(
    0,
    lastUserIndex + 1
  );

  saveChats();
  renderAll();

  send(question, { regenerate: true });
}

/* ==================== INPUT ==================== */

function resizeInput() {
  if (!input) return;

  input.style.height = "auto";

  input.style.height =
    Math.min(input.scrollHeight, 160) + "px";
}

$("form").addEventListener("submit", event => {
  event.preventDefault();
  send(input.value);
});

input.addEventListener("input", resizeInput);

input.addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    send(input.value);
  }
});

document.querySelectorAll(".cards button").forEach(button => {
  button.addEventListener("click", () => {
    send(button.dataset.q);
  });
});

/* ==================== SIDEBAR ==================== */

$("new").addEventListener("click", newChat);

document.addEventListener("keydown", event => {
  if (
    (event.ctrlKey || event.metaKey) &&
    event.key.toLowerCase() === "k"
  ) {
    event.preventDefault();
    newChat();
  }

  if (event.key === "Escape") {
    closeSidebar();
  }
});

$("menu")?.addEventListener("click", () => {
  $("side").classList.add("open");
  $("scrim").classList.add("open");
});

$("scrim")?.addEventListener("click", closeSidebar);

/* ==================== VOICE INPUT ==================== */

const SpeechRecognitionAPI =
  window.SpeechRecognition ||
  window.webkitSpeechRecognition;

const mic = $("mic");

if (!SpeechRecognitionAPI) {
  if (mic) mic.hidden = true;

} else if (mic) {
  const recognition = new SpeechRecognitionAPI();

  recognition.lang = "en-IN";
  recognition.interimResults = true;

  let listening = false;

  mic.addEventListener("click", () => {
    if (listening) {
      recognition.stop();
    } else {
      recognition.start();
    }
  });

  recognition.onstart = () => {
    listening = true;
    mic.classList.add("live");
  };

  recognition.onend = () => {
    listening = false;
    mic.classList.remove("live");
  };

  recognition.onerror = () => {
    toast("Microphone not available");
  };

  recognition.onresult = event => {
    input.value = Array.from(event.results)
      .map(result => result[0].transcript)
      .join("");

    resizeInput();
  };
}

/* ==================== INITIALIZE ==================== */

current = chats[0] || null;

if (current) {
  renderAll();
} else {
  newChat();
}


/* ===== Sidebar toggle ===== */
(() => {
  const body = document.body, side = document.getElementById("side"),
        scrim = document.getElementById("scrim"), btn = document.getElementById("menu");
  const mobile = () => matchMedia("(max-width: 820px)").matches;
  const sync = () => btn.setAttribute("aria-expanded",
    mobile() ? side.classList.contains("open") : !body.classList.contains("side-hidden"));

  try { if (localStorage.getItem("cg-side") === "hidden") body.classList.add("side-hidden"); } catch (_) {}

  btn.onclick = () => {
    if (mobile()) {
      const open = side.classList.toggle("open");
      scrim.classList.toggle("open", open);
    } else {
      const hidden = body.classList.toggle("side-hidden");
      try { localStorage.setItem("cg-side", hidden ? "hidden" : "shown"); } catch (_) {}
    }
    sync();
  };
  document.addEventListener("keydown", e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") { e.preventDefault(); btn.click(); }
  });
  addEventListener("resize", sync);
  sync();
})();
