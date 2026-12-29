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
let clients = [];
let todo = [];
let tab = "invoices";
let demoStarting = false;

const UNPAID = ["SENT", "UNPAID", "PARTIALLY_PAID"];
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

function ask(title, text, yes, withDate) {
  $("paid-on").hidden = !withDate;
  const now = new Date().toLocaleDateString("en-CA");
  $("paid-date").max = now;
  $("paid-date").value = now;
  $("confirm-title").textContent = title;
  $("confirm-text").textContent = text;
  $("confirm-yes").textContent = yes;
  const dlg = $("confirm");
  dlg.returnValue = "no";
  dlg.showModal();
  return new Promise((done) => dlg.addEventListener("close", () => done(dlg.returnValue === "yes"), { once: true }));
}

function sumByCurrency(list, value) {
  const sums = {};
  for (const inv of list) {
    const cur = inv.currency || "USD";
    sums[cur] = (sums[cur] || 0) + value(inv);
  }
  return Object.entries(sums).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
}

const owed = (inv) => Number(inv.owed ?? inv.amount ?? 0);
const paidSoFar = (inv) => (PAID.includes(inv.status) ? Number(inv.amount || 0) : Number(inv.amount || 0) - owed(inv));
const clientOf = (inv) => clients.find((c) => c.email === inv.recipientEmail?.toLowerCase());

function renderTotals() {
  const groups = [
    ["Waiting to be paid", invoices.filter((i) => UNPAID.includes(i.status)), owed],
    ["Overdue", invoices.filter((i) => stage(i) === "Overdue"), owed],
    ["Paid", invoices.filter((i) => stage(i) === "Paid" || i.status === "PARTIALLY_PAID"), paidSoFar],
  ];
  $("totals").innerHTML = groups.map(([label, list, value]) => {
    const sums = sumByCurrency(list, value);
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

function renderToday() {
  $("today-card").hidden = !todo.length;
  $("today").innerHTML = todo.map((t) => `<div class="chase">
    <div><strong>${esc(t.client)}</strong>, ${esc(money(t.amount, t.currency))}<p>${esc(t.reason)}</p></div>
    <button class="ghost" data-remind="${esc(t.invoiceId)}">Remind</button>
  </div>`).join("");
}

// Each dot is a past payment, placed by how many days after the due date it came.
function strip(c, labels) {
  const max = Math.max(21, ...c.late);
  const min = Math.min(-5, ...c.late);
  const x = (d) => ((d - min) / (max - min)) * 100;
  const text = c.late.map((d) => (d > 0 ? `${d} days late` : d < 0 ? `${-d} days early` : "on time")).join(", ");
  return `<span class="strip" role="img" aria-label="Past payments: ${esc(text || "none")}">
    <i class="due" style="left:${x(0)}%"></i>
    ${c.late.map((d) => `<i class="pay ${d > 1 ? "late" : ""}" style="left:${x(d)}%"></i>`).join("")}
    ${labels ? `<b style="left:${x(0)}%">Due date</b><b style="left:100%">${max} days late</b>` : ""}</span>`;
}

function renderClients() {
  const shown = clients.filter((c) => `${c.name || ""} ${c.email}`.toLowerCase().includes(query));
  $("list").innerHTML = shown.length ? shown.map((c) => `<button class="inv client" data-client="${esc(c.email)}">
      <span class="who">${esc(c.name || c.email)}<small>${esc(c.name ? c.email : "")}</small></span>
      ${strip(c)}
      <span class="habit ${c.typicalLate > 7 ? "bad" : ""}">${esc(c.habit)}</span>
    </button>`).join("") : `<p class="empty">${clients.length ? "No clients match." : "Clients appear here once you bill someone."}</p>`;
}

function renderList() {
  $("filters").hidden = tab === "clients";
  $("search").placeholder = tab === "clients" ? "Search client" : "Search client or number";
  for (const b of $("tabs").children) b.setAttribute("aria-pressed", b.dataset.tab === tab);
  if (tab === "clients") return renderClients();
  const names = ["All", "Draft", "Sent", "Overdue", "Paid"];
  $("filters").innerHTML = names.map((n) => {
    const count = n === "All" ? invoices.length : invoices.filter((i) => stage(i) === n).length;
    return `<button data-filter="${n}" aria-pressed="${n === filter}">${n} ${count}</button>`;
  }).join("");

  const shown = invoices.filter((i) =>
    (filter === "All" || stage(i) === filter) &&
    `${who(i)} ${i.recipientEmail || ""} ${i.invoiceNumber || ""}`.toLowerCase().includes(query));

  if (!shown.length) {
    $("list").innerHTML = `<p class="empty">${invoices.length ? "No invoices match." : demoStarting ? "Creating three sample invoices in PayPal. This takes a few seconds." : "No invoices yet. Ask the assistant to bill someone."}</p>`;
    return;
  }
  $("list").innerHTML = shown.map((inv) => {
    const st = stage(inv);
    return `<button class="inv ${inv.id === selected ? "on" : ""}" data-id="${esc(inv.id)}">
      <span class="who">${esc(who(inv))}<small>${esc(inv.invoiceNumber ? "No. " + inv.invoiceNumber : inv.id)}</small></span>
      <span class="when">${esc(dueText(inv))}</span>
      <span class="tag ${esc(st)}">${esc(st)}</span>
      <span class="amt">${esc(money(inv.amount, inv.currency))}${inv.status === "PARTIALLY_PAID" ? `<small>${esc(money(owed(inv), inv.currency))} left</small>` : ""}</span>
    </button>`;
  }).join("");
}

function render() {
  const focused = document.activeElement;
  const box = focused?.closest?.("#list, #timeline, #filters, #today");
  const key = focused?.dataset?.id ? `[data-id="${focused.dataset.id}"]` : focused?.dataset?.filter ? `[data-filter="${focused.dataset.filter}"]`
    : focused?.dataset?.client ? `[data-client="${focused.dataset.client}"]`
    : focused?.dataset?.remind ? `[data-remind="${focused.dataset.remind}"]` : null;
  renderTotals();
  renderToday();
  renderTimeline();
  renderList();
  if (box && key) box.querySelector(key)?.focus({ preventScroll: true });
}

async function loadInvoices() {
  try {
    ({ invoices, clients, todo } = await api("/api/invoices"));
    render();
  } catch (err) {
    if (!invoices.length) $("list").innerHTML = `<p class="empty">${esc(err.message)}</p>`;
  }
}

function payNote(inv) {
  const c = clientOf(inv);
  const open = c?.open.find((o) => o.id === inv.id);
  if (!c?.known || stage(inv) === "Paid") return "";
  const parts = [c.habit + "."];
  if (open?.expectedOn) parts.push(`Expect the money around ${shortDate(open.expectedOn)}.`);
  if (open?.remindOn > new Date().toLocaleDateString("en-CA")) parts.push(`Best day to remind them is ${shortDate(open.remindOn)}.`);
  return `<p class="note">${esc(parts.join(" "))}</p>`;
}

function openClient(email) {
  const c = clients.find((x) => x.email === email);
  if (!c) return;
  selected = null;
  const first = c.name ? c.name.split(" ")[0] : "them";
  const advice = !c.known ? "Two past payments are enough to start giving advice. Add any you remember."
    : c.deposit ? `Ask for ${c.deposit}% upfront next time, and remind ${first} 3 days before the due date.`
    : c.typicalLate > 1 ? `Remind ${first} on the due date. No deposit needed.`
    : `No deposit needed. Give ${first} 3 days before you send a reminder.`;
  $("drawer").innerHTML = `
    <button class="ghost close" data-close>Close</button>
    <h2 id="drawer-title">${esc(c.name || c.email)}</h2>
    <p class="big habit-big">${esc(c.habit)}</p>
    ${c.late.length ? strip(c, true) : ""}
    <p class="note">${esc(advice)}</p>
    <p class="basis">${c.late.length ? `Based on ${c.late.length} past payment${c.late.length > 1 ? "s" : ""}, using the middle value.` : ""}</p>
    <div class="row"><button class="primary" data-bill="${esc(c.email)}">${c.deposit ? `Bill with ${c.deposit}% upfront` : "Bill this client"}</button></div>
    <form class="past" id="past">
      <label>Add an earlier payment
        <span><input name="lateDays" type="number" min="-365" max="365" step="1" required placeholder="0" /> days late</span>
      </label>
      <button class="ghost">Add</button>
      <p class="basis">Use 0 for on time, or a minus number for early.</p>
    </form>`;
  $("past").onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api("/api/payments", { clientEmail: c.email, clientName: c.name, lateDays: e.target.lateDays.value });
      await loadInvoices();
      if ($("drawer").open) openClient(email);
    } catch (err) {
      toast(err.message);
    }
  };
  if (!$("drawer").open) $("drawer").showModal();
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
    ${payNote(inv)}
    <dl>
      <dt>Status</dt><dd><span class="tag ${esc(st)}">${esc(st)}</span></dd>
      <dt>Due</dt><dd>${esc(!inv.dueDate ? "No due date" : st === "Sent" || st === "Overdue" ? `${shortDate(inv.dueDate)} (${dueText(inv).toLowerCase()})` : shortDate(inv.dueDate))}</dd>
      ${inv.description ? `<dt>For</dt><dd>${esc(inv.description)}</dd>` : ""}
      ${inv.status === "PARTIALLY_PAID" ? `<dt>Still owed</dt><dd>${esc(money(owed(inv), inv.currency))}</dd>` : ""}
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
  send_reminder: (inv) => ["Send a reminder?", `${who(inv)} will be reminded about ${money(owed(inv), inv.currency)}.`, "Send reminder", "Reminder sent"],
  mark_paid: (inv) => ["Mark as paid?", `This records ${money(owed(inv), inv.currency)} from ${who(inv)} as received.`, "Mark as paid", "Marked as paid"],
};

async function runAction(tool, id, btn) {
  const inv = invoices.find((i) => i.id === id);
  const [title, text, yes, done] = ACTIONS[tool](inv);
  if (!(await ask(title, text, yes, tool === "mark_paid"))) return;
  const input = { invoiceId: id };
  if (tool === "mark_paid") input.paidOn = $("paid-date").value;
  btn.disabled = true;
  try {
    await api("/api/confirm", { sessionId, action: { tool, input } });
    $("drawer").close();
    toast(done);
    loadInvoices();
  } catch (err) {
    toast(err.message);
    btn.disabled = false;
  }
}

const remindResult = (r) => `Reminders sent for ${r.reminded} of ${r.overdue} overdue invoices`;

$("today").onclick = (e) => {
  const btn = e.target.closest("[data-remind]");
  if (btn) runAction("send_reminder", btn.dataset.remind, btn);
};
$("tabs").onclick = (e) => {
  if (!e.target.dataset.tab) return;
  tab = e.target.dataset.tab;
  renderList();
};
$("list").onclick = $("timeline").onclick = (e) => {
  const client = e.target.closest("[data-client]");
  if (client) return openClient(client.dataset.client);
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
  const bill = e.target.closest("[data-bill]");
  if (bill) {
    const c = clients.find((x) => x.email === bill.dataset.bill);
    $("drawer").close();
    showView("chat");
    $("input").value = `Invoice ${c.email} 400 for new work, due in 14 days${c.deposit ? `, ${c.deposit}% upfront` : ""}`;
    $("input").focus();
    return;
  }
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
    loadInvoices();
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

function showView(view) {
  document.body.dataset.view = view;
  for (const b of document.querySelector(".views").children) b.setAttribute("aria-pressed", b.dataset.view === view);
}
document.querySelector(".views").onclick = (e) => e.target.dataset.view && showView(e.target.dataset.view);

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

try {
  demoStarting = !!sessionStorage.getItem("new-demo");
  sessionStorage.removeItem("new-demo");
} catch {}
loadInvoices();
if (demoStarting) {
  // The samples arrive one by one, so check often until they settle.
  let checks = 0;
  const timer = setInterval(async () => {
    await loadInvoices();
    const settled = ["Draft", "Sent", "Paid"].every((s) => invoices.some((i) => stage(i) === s));
    if (settled || ++checks >= 12) {
      clearInterval(timer);
      demoStarting = false;
      render();
    }
  }, 3000);
}
setInterval(() => document.visibilityState === "visible" && loadInvoices(), 15000);
