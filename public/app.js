const $ = (id) => document.getElementById(id);

const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch {} },
};

const sessionId = store.get("payagent-session") || crypto.randomUUID?.() || "s-" + Date.now() + Math.random();
store.set("payagent-session", sessionId);

let invoices = [];
let filter = "All";
let query = "";
let selected = null;

const UNPAID = ["SENT", "UNPAID"];
const PAID = ["PAID", "MARKED_AS_PAID"];

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const who = (inv) => inv.recipientName || inv.recipientEmail || "No recipient";
const dateFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const toDate = (iso) => new Date(iso + "T00:00:00");
const shortDate = (iso) => dateFmt.format(toDate(iso));

function today() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

const daysFromNow = (iso) => Math.round((toDate(iso) - today()) / 86400000);

function money(value, currency) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: currency || "USD" }).format(Number(value || 0));
}

function stage(inv) {
  if (inv.status === "DRAFT") return "Draft";
  if (PAID.includes(inv.status)) return "Paid";
  if (UNPAID.includes(inv.status)) return inv.dueDate && daysFromNow(inv.dueDate) < 0 ? "Overdue" : "Sent";
  return inv.status.toLowerCase().replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

function dueText(inv) {
  if (!inv.dueDate) return "No due date";
  const st = stage(inv);
  if (st !== "Sent" && st !== "Overdue") return "Due " + shortDate(inv.dueDate);
  const d = daysFromNow(inv.dueDate);
  if (d === 0) return "Due today";
  const n = Math.abs(d);
  return d < 0 ? `${n} day${n > 1 ? "s" : ""} late` : `Due in ${n} day${n > 1 ? "s" : ""}`;
}

async function api(path, body) {
  const res = await fetch(path, body && {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.status === 401) {
    location.href = "/login";
    return new Promise(() => {});
  }
  const data = await res.json();
  if (data.error) throw new Error(data.error);
  return data;
}

let toastTimer;
function toast(text) {
  $("toast").textContent = text;
  $("toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("show"), 4000);
}

function ask(title, text, yes) {
  $("confirm-title").textContent = title;
  $("confirm-text").textContent = text;
  $("confirm-yes").textContent = yes;
  const dlg = $("confirm");
  dlg.returnValue = "no";
  dlg.showModal();
  return new Promise((done) => dlg.addEventListener("close", () => done(dlg.returnValue === "yes"), { once: true }));
}

function sumByCurrency(list) {
  const sums = {};
  for (const inv of list) {
    const cur = inv.currency || "USD";
    sums[cur] = (sums[cur] || 0) + Number(inv.amount || 0);
  }
  return Object.entries(sums).sort((a, b) => b[1] - a[1]);
}

function renderTotals() {
  const groups = [
    ["Waiting to be paid", invoices.filter((i) => UNPAID.includes(i.status))],
    ["Overdue", invoices.filter((i) => stage(i) === "Overdue")],
    ["Paid", invoices.filter((i) => stage(i) === "Paid")],
  ];
  $("totals").innerHTML = groups.map(([label, list]) => {
    const sums = sumByCurrency(list);
    const lines = sums.length ? sums.map(([cur, n]) => `<p>${esc(money(n, cur))}</p>`).join("") : "<p>None</p>";
    return `<div class="total"><h2>${label}</h2>${lines}</div>`;
  }).join("");
}

function renderTimeline() {
  const open = invoices.filter((i) => UNPAID.includes(i.status) && i.dueDate);
  const late = open.filter((i) => stage(i) === "Overdue");
  $("remind-all").hidden = !late.length;
  $("remind-all").textContent = `Remind ${late.length} overdue`;
  if (!open.length) {
    $("timeline").innerHTML = '<p class="empty">Invoices you send will show up here by due date.</p>';
    return;
  }

  const days = open.map((i) => daysFromNow(i.dueDate));
  const min = Math.min(-7, ...days);
  const max = Math.max(14, ...days);
  const x = (d) => ((d - min) / (max - min)) * 100;
  const label = (d) => {
    const date = today();
    date.setDate(date.getDate() + d);
    return dateFmt.format(date);
  };

  let html = `<div class="axis"></div><div class="today" style="left:${x(0)}%"></div>
    <span class="label now" style="left:${x(0)}%">Today</span>`;
  for (const d of [min, max]) {
    if (Math.abs(x(d) - x(0)) > 14) html += `<span class="label" style="left:${x(d)}%">${label(d)}</span>`;
  }

  const stacks = {};
  for (const inv of open) {
    const d = daysFromNow(inv.dueDate);
    const slot = Math.round(x(d) / 3);
    const level = (stacks[slot] = (stacks[slot] ?? -1) + 1);
    const pos = x(d) + Math.floor(level / 4) * 1.5;
    const edge = pos < 20 ? "start" : pos > 80 ? "end" : "";
    const tip = esc(`${who(inv)}, ${money(inv.amount, inv.currency)}, ${dueText(inv).toLowerCase()}`);
    html += `<button class="dot ${edge} ${d < 0 ? "late" : ""} ${inv.id === selected ? "on" : ""}" data-id="${esc(inv.id)}"
      style="left:${pos}%;bottom:${32 + (level % 4) * 18}px" data-tip="${tip}" aria-label="${tip}"></button>`;
  }
  $("timeline").innerHTML = html;
}

function renderList() {
  const names = ["All", "Draft", "Sent", "Overdue", "Paid"];
  $("filters").innerHTML = names.map((n) => {
    const count = n === "All" ? invoices.length : invoices.filter((i) => stage(i) === n).length;
    return `<button data-filter="${n}" aria-pressed="${n === filter}">${n} ${count}</button>`;
  }).join("");

  const shown = invoices.filter((i) =>
    (filter === "All" || stage(i) === filter) &&
    `${who(i)} ${i.recipientEmail || ""} ${i.invoiceNumber || ""}`.toLowerCase().includes(query));

  if (!shown.length) {
    $("list").innerHTML = `<p class="empty">${invoices.length ? "No invoices match." : "No invoices yet. Ask the assistant to bill someone."}</p>`;
    return;
  }
  $("list").innerHTML = shown.map((inv) => {
    const st = stage(inv);
    return `<button class="inv ${inv.id === selected ? "on" : ""}" data-id="${esc(inv.id)}">
      <span class="who">${esc(who(inv))}<small>${esc(inv.invoiceNumber ? "No. " + inv.invoiceNumber : inv.id)}</small></span>
      <span class="when">${esc(dueText(inv))}</span>
      <span class="tag ${esc(st)}">${esc(st)}</span>
      <span class="amt">${esc(money(inv.amount, inv.currency))}</span>
    </button>`;
  }).join("");
}

function render() {
  const focused = document.activeElement;
  const box = focused?.closest?.("#list, #timeline, #filters");
  const key = focused?.dataset?.id ? `[data-id="${focused.dataset.id}"]` : focused?.dataset?.filter ? `[data-filter="${focused.dataset.filter}"]` : null;
  renderTotals();
  renderTimeline();
  renderList();
  if (box && key) box.querySelector(key)?.focus({ preventScroll: true });
}

async function loadInvoices() {
  try {
    invoices = (await api("/api/invoices")).invoices || [];
    render();
  } catch (err) {
    if (!invoices.length) $("list").innerHTML = `<p class="empty">${esc(err.message)}</p>`;
  }
}

function drawDrawer(inv) {
  const st = stage(inv);
  const step = { Draft: 0, Sent: 1, Overdue: 1, Paid: 2 }[st] ?? -1;
  const actions = {
    Draft: '<button class="primary" data-act="send_invoice">Send to client</button>',
    Sent: '<button class="primary" data-act="mark_paid">Mark as paid</button><button class="ghost" data-act="send_reminder">Send reminder</button>',
    Overdue: '<button class="primary" data-act="send_reminder">Send reminder</button><button class="ghost" data-act="mark_paid">Mark as paid</button>',
  }[st] || "";
  const link = inv.viewUrl?.startsWith("https://") && st !== "Draft"
    ? `<p style="margin-top:20px"><a href="${esc(inv.viewUrl)}" target="_blank" rel="noopener">See what the client sees</a></p>` : "";
  $("drawer").innerHTML = `
    <button class="ghost close" data-close>Close</button>
    <h2 id="drawer-title">${esc(who(inv))}</h2>
    <p class="big">${esc(money(inv.amount, inv.currency))}</p>
    <ol class="steps">${["Draft", "Sent", "Paid"].map((s, i) => `<li class="${i <= step ? "done" : ""}">${s}</li>`).join("")}</ol>
    <dl>
      <dt>Status</dt><dd><span class="tag ${esc(st)}">${esc(st)}</span></dd>
      <dt>Due</dt><dd>${esc(!inv.dueDate ? "No due date" : st === "Sent" || st === "Overdue" ? `${shortDate(inv.dueDate)} (${dueText(inv).toLowerCase()})` : shortDate(inv.dueDate))}</dd>
      ${inv.description ? `<dt>For</dt><dd>${esc(inv.description)}</dd>` : ""}
      <dt>Email</dt><dd>${esc(inv.recipientEmail || "None")}</dd>
      <dt>Number</dt><dd>${esc(inv.invoiceNumber || inv.id)}</dd>
    </dl>
    <div class="row">${actions}</div>${link}`;
}

async function openInvoice(id) {
  const inv = invoices.find((i) => i.id === id);
  if (!inv) return;
  selected = id;
  render();
  drawDrawer(inv);
  if (!$("drawer").open) $("drawer").showModal();
  try {
    const full = await api("/api/invoices/" + encodeURIComponent(id));
    if (selected === id) drawDrawer(full);
  } catch {}
}

const ACTIONS = {
  send_invoice: (inv) => ["Send this invoice?", `${who(inv)} will get an invoice for ${money(inv.amount, inv.currency)}.`, "Send invoice", "Invoice sent"],
  send_reminder: (inv) => ["Send a reminder?", `${who(inv)} will be reminded about ${money(inv.amount, inv.currency)}.`, "Send reminder", "Reminder sent"],
  mark_paid: (inv) => ["Mark as paid?", `This records ${money(inv.amount, inv.currency)} from ${who(inv)} as received.`, "Mark as paid", "Marked as paid"],
};

async function runAction(tool, id, btn) {
  const inv = invoices.find((i) => i.id === id);
  const [title, text, yes, done] = ACTIONS[tool](inv);
  if (!(await ask(title, text, yes))) return;
  btn.disabled = true;
  try {
    await api("/api/confirm", { sessionId, action: { tool, input: { invoiceId: id } } });
    $("drawer").close();
    toast(done);
    loadInvoices();
  } catch (err) {
    toast(err.message);
    btn.disabled = false;
  }
}

const remindResult = (r) => `Reminders sent for ${r.reminded} of ${r.overdue} overdue invoices`;

$("list").onclick = $("timeline").onclick = (e) => {
  const el = e.target.closest("[data-id]");
  if (el) openInvoice(el.dataset.id);
};
$("filters").onclick = (e) => {
  const el = e.target.closest("[data-filter]");
  if (!el) return;
  filter = el.dataset.filter;
  render();
};
$("search").oninput = (e) => {
  query = e.target.value.trim().toLowerCase();
  renderList();
};
$("drawer").onclick = (e) => {
  if (e.target === $("drawer") && e.offsetX < 0) return $("drawer").close();
  if (e.target.closest("[data-close]")) return $("drawer").close();
  const btn = e.target.closest("[data-act]");
  if (btn) runAction(btn.dataset.act, selected, btn);
};
$("drawer").onclose = () => {
  selected = null;
  render();
};
$("remind-all").onclick = async (e) => {
  const btn = e.currentTarget;
  const late = invoices.filter((i) => stage(i) === "Overdue");
  if (!(await ask("Remind every overdue client?", `This sends ${late.length} reminder${late.length > 1 ? "s" : ""} through PayPal.`, "Send reminders"))) return;
  btn.disabled = true;
  try {
    toast(remindResult((await api("/api/confirm", { sessionId, action: { tool: "remind_overdue", input: {} } })).result));
  } catch (err) {
    toast(err.message);
  } finally {
    btn.disabled = false;
  }
};

// Gemini answers with light markdown: bold text and bullet lists.
function format(text) {
  const bold = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/`(.+?)`/g, "$1");
  let html = "";
  let inList = false;
  for (const line of text.split("\n")) {
    const item = line.match(/^\s*[-*]\s+(.*)/);
    if (!!item !== inList) {
      html += item ? "<ul>" : "</ul>";
      inList = !!item;
    }
    if (item) html += `<li>${bold(item[1])}</li>`;
    else if (line.trim()) html += `<p>${bold(line)}</p>`;
  }
  return html + (inList ? "</ul>" : "");
}

function addMessage(role, text) {
  const el = document.createElement("div");
  el.className = "msg " + role;
  el.textContent = text;
  $("messages").append(el);
  $("messages").scrollTop = $("messages").scrollHeight;
  return el;
}

function showPending(actions) {
  const box = $("pending");
  box.hidden = !actions?.length;
  if (box.hidden) return;
  const [action, ...rest] = actions;
  const inv = invoices.find((i) => i.id === action.input?.invoiceId);
  const text = inv && ACTIONS[action.tool] ? ACTIONS[action.tool](inv)[1] : action.description;
  box.innerHTML = `<p>${esc(text)}</p><div class="row"><button class="primary">Confirm</button><button class="ghost">Cancel</button></div>`;
  const [yes, no] = box.querySelectorAll("button");
  yes.onclick = async () => {
    yes.disabled = no.disabled = true;
    try {
      const { result } = await api("/api/confirm", { sessionId, action });
      addMessage("agent", action.tool === "remind_overdue" ? remindResult(result) + "." : `Done. This invoice is now ${stage(result).toLowerCase()}.`);
      showPending(rest);
      loadInvoices();
    } catch (err) {
      addMessage("agent error", err.message);
      yes.disabled = no.disabled = false;
    }
  };
  no.onclick = () => {
    addMessage("agent", "Cancelled. Nothing was changed.");
    showPending(rest);
  };
}

let busy = false;
async function sendMessage(text) {
  if (busy) return;
  busy = true;
  $("send").disabled = true;
  $("starters").hidden = true;
  addMessage("user", text);
  const reply = addMessage("agent busy", "Working on it...");
  try {
    const data = await api("/api/chat", { sessionId, message: text, currency: $("currency").value });
    reply.className = "msg agent";
    reply.innerHTML = format(data.reply);
    if (data.invoicesChanged) await loadInvoices();
    showPending(data.pendingActions);
  } catch (err) {
    reply.className = "msg agent error";
    reply.textContent = err.message;
  } finally {
    busy = false;
    $("send").disabled = false;
    $("messages").scrollTop = $("messages").scrollHeight;
  }
}

$("composer").onsubmit = (e) => {
  e.preventDefault();
  const text = $("input").value.trim();
  if (!text || busy) return;
  $("input").value = "";
  sendMessage(text);
};
$("input").onkeydown = (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $("composer").requestSubmit();
  }
};
$("starters").onclick = (e) => {
  const btn = e.target.closest("button");
  if (btn?.dataset.send) sendMessage(btn.dataset.send);
  else if (btn) {
    $("input").value = btn.dataset.fill;
    $("input").focus();
  }
};

$("currency").value = store.get("payagent-currency") || "USD";
$("currency").onchange = (e) => store.set("payagent-currency", e.target.value);

const isDark = () => (document.documentElement.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")) === "dark";
$("theme").textContent = isDark() ? "Light mode" : "Dark mode";
$("theme").onclick = () => {
  const next = isDark() ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  store.set("payagent-theme", next);
  $("theme").textContent = next === "dark" ? "Light mode" : "Dark mode";
};

document.querySelector(".views").onclick = (e) => {
  const view = e.target.dataset.view;
  if (!view) return;
  document.body.dataset.view = view;
  for (const b of e.currentTarget.children) b.setAttribute("aria-pressed", b.dataset.view === view);
};

api("/api/health")
  .then((d) => {
    $("env").textContent = d.ok ? (d.env === "live" ? "Live" : "Sandbox") : "Setup needed: " + d.missing.join(", ");
    $("env").classList.toggle("offline", !d.ok);
  })
  .catch(() => {
    $("env").textContent = "Offline";
    $("env").classList.add("offline");
  });

api("/api/me").then((me) => {
  $("user").textContent = me.name;
  $("user").title = me.guest ? "" : me.email;
  $("save").hidden = !me.guest;
  if (me.guest) $("logout").textContent = "Leave demo";
}).catch(() => {});
$("logout").onclick = async () => {
  await fetch("/api/logout", { method: "POST" });
  location.href = "/";
};

loadInvoices();
setInterval(() => document.visibilityState === "visible" && loadInvoices(), 15000);
