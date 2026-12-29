const $ = (id) => document.getElementById(id);
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

const EXAMPLES = [
  { say: "Bill Maya $250 for the logo, due in a week", who: "Maya Fischer", what: "Logo design", days: 7, total: "$250.00" },
  { say: "Invoice Tom 400 for website copy, he has two weeks", who: "Tom Reilly", what: "Website copy", days: 14, total: "$400.00" },
  { say: "Lena owes me €320 for the product photos", who: "Lena Koch", what: "Product photos", days: null, total: "€320.00" },
];

let round = 0;

function due(days) {
  if (days === null) return "No due date";
  const d = new Date();
  d.setDate(d.getDate() + days);
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long" }).format(d);
}

async function play(i) {
  const mine = ++round;
  const ex = EXAMPLES[i];
  [...$("examples").children].forEach((b, n) => b.setAttribute("aria-pressed", n === i));
  $("paper").classList.add("away");
  $("gate").classList.add("away");
  $("typed").textContent = "Reading that...";
  await wait(still ? 0 : 750);
  if (mine !== round) return;

  $("stamp").className = "stamp";
  $("p-state").textContent = "Draft";
  $("p-who").textContent = ex.who;
  $("p-what").textContent = ex.what;
  $("p-due").textContent = due(ex.days);
  $("p-total").textContent = ex.total;
  $("paper").classList.remove("away");
  $("typed").textContent = `Drafted an invoice to ${ex.who.split(" ")[0]} for ${ex.total}. Nothing has been sent yet.`;
  await wait(still ? 0 : 500);
  if (mine !== round) return;
  $("gate-text").textContent = `Send it to ${ex.who.split(" ")[0]}?`;
  $("gate-yes").textContent = "Confirm";
  $("gate-yes").onclick = () => send(mine, ex);
  $("gate").classList.remove("away");
}

async function stamp(text, paid) {
  $("stamp").className = "stamp";
  $("stamp").textContent = text;
  void $("stamp").offsetWidth;
  $("stamp").className = "stamp on" + (paid ? " paid" : "");
  $("p-state").textContent = text;
}

async function send(mine, ex) {
  const first = ex.who.split(" ")[0];
  $("gate").classList.add("away");
  stamp("Sent");
  $("typed").textContent = `Sent to ${first} through PayPal.`;
  await wait(2200);
  if (mine !== round) return;
  stamp("Paid", true);
  $("typed").textContent = `A few days later, ${first} pays and the invoice moves to Paid.`;
  $("gate-text").textContent = "That was an example. The demo is the real thing.";
  $("gate-yes").textContent = "Try the demo";
  $("gate-yes").onclick = () => startDemo($("gate-yes"));
  $("gate").classList.remove("away");
}

EXAMPLES.forEach((ex, i) => {
  const b = document.createElement("button");
  b.textContent = ex.say;
  b.onclick = () => play(i);
  $("examples").append(b);
});
play(0);

async function startDemo(btn) {
  const buttons = [...document.querySelectorAll("[data-demo]"), $("gate-yes")];
  const status = document.querySelectorAll("[data-status]");
  const label = btn.textContent;
  buttons.forEach((b) => (b.disabled = true));
  btn.textContent = "Setting up...";
  status.forEach((s) => (s.textContent = "Opening your demo dashboard."));
  try {
    const res = await fetch("/api/guest", { method: "POST" });
    if (!res.ok) throw new Error((await res.json()).error);
    try { sessionStorage.setItem("new-demo", "1"); } catch {}
    location.href = "/";
  } catch (err) {
    status.forEach((s) => (s.textContent = err instanceof TypeError ? "Couldn't reach PayAgent. Try again." : err.message));
    btn.textContent = label;
    buttons.forEach((b) => (b.disabled = false));
  }
}
document.querySelectorAll("[data-demo]").forEach((b) => (b.onclick = () => startDemo(b)));
