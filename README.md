# PayAgent

An AI invoicing assistant built on PayPal and Google Gemini. You tell it who to
bill in plain English, and it creates, sends, tracks, and chases PayPal invoices
for you.

## Live demo

**https://payagent-m37p.onrender.com**

Press **Try the demo** to get a dashboard with sample invoices, no sign up needed. Create an
account if you want to keep it. It runs on the PayPal sandbox,
so no real money moves.

> Hosted on Render's free tier. If it has been idle, the first load can take up
> to a minute to wake up, then it is fast.

## Why I built this

AI is changing almost every field, but when I looked at online payments I didn't
see much of it reaching everyday users. I'm Sandhya, and I built PayAgent to bring
AI into payments in a way that actually helps people: anyone can handle their
invoicing just by typing a sentence, instead of clicking through forms.

## What it does

PayPal is at the core of the project, and Gemini is the layer that lets you talk
to it:

- **Your own account.** Sign up and you only see the invoices you created. Guests can
  try it first and turn the demo into an account later.
- **Create invoices by chatting.** Say "Invoice sam@acme.com $400 for October
  design work, due in 15 days" and it prepares a real PayPal draft invoice.
- **Send with one click.** Drafting is automatic. Sending an invoice or a
  reminder always asks for your confirmation first, so nothing goes out by
  accident.
- **Track payments.** Ask "what's unpaid?" or "who's overdue?" and it reads live
  status straight from PayPal.
- **Mark invoices paid.** Record a payment when a client pays, so you can follow
  an invoice all the way from draft to paid.
- **Late payer advice.** After two payments from a client, PayAgent works out how late
  they usually pay. It picks the day to remind them, estimates when the money will arrive,
  and suggests a deposit for clients who are more than a week late. The deposit is a separate
  invoice, because PayPal doesn't allow part payments in every country. You can add payments
  from before you used PayAgent.
- **Cash-flow insights.** Ask "how's my cash flow?" and it summarizes what you're
  owed, what's overdue, what's been paid, and your most overdue client.
- **Chase everyone at once.** Say "remind everyone who's overdue" (or click
  **Remind overdue**) and it sends a reminder to every late payer in one step.
- **Dashboard.** Totals for each currency, a timeline of when money is due, and
  filters and search. Click an invoice to send it, send a reminder or mark it paid.

## How it works

Your message goes to Gemini along with a list of PayPal actions it can call.
Drafting invoices and reading data happen straight away. Sending an invoice,
sending reminders and marking something paid wait until you press Confirm.

- `src/agent.js` runs the Gemini function-calling loop and the confirmation gate.
- `src/paypal.js` holds the PayPal REST calls (auth, create, send, remind, record payment, list, get).
- `src/tools.js` defines the tools Gemini can use and which ones need confirmation.
- `src/auth.js` handles sign up, log in and sessions. `src/db.js` stores who owns which invoice.
- `src/clients.js` holds the rules for payment habits, reminder days and deposits.
- `src/server.js` is the Express API and serves the web UI.
- `public/` is the chat and dashboard front-end (plain HTML, CSS, JS).

## Run it yourself

### Prerequisites
- Node.js 18 or newer
- A free PayPal Developer account: https://developer.paypal.com/
- A free Google Gemini API key: https://aistudio.google.com/apikey
- A Postgres database for accounts, such as a free one from https://neon.tech

### 1. PayPal sandbox credentials
1. Sign in to the [PayPal Developer Dashboard](https://developer.paypal.com/dashboard/).
2. Under Apps & Credentials, Sandbox tab, open (or create) a REST app and copy the
   Client ID and Secret.
3. Under Testing Tools, Sandbox Accounts, note a Business account (the sender) and
   a Personal account email (a test recipient). These come with fake balances.

### 2. Configure
```bash
cp .env.example .env
# then edit .env and add your PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET,
# GEMINI_API_KEY and DATABASE_URL
```

### 3. Install and start
```bash
npm install
npm start
```
Open http://localhost:3000. Visit http://localhost:3000/api/health to confirm your
keys are detected.

### Run with Docker (optional)
```bash
docker compose up --build
```

## Things to try

1. `Invoice <a sandbox personal email> $250 for logo design, due in 7 days` creates a draft.
2. `Send it`, then confirm, and the status changes to sent.
3. Click **Mark paid** on a sent invoice, or say `mark it paid`, to complete the cycle.
4. `How's my cash flow?` gives you a summary of what's owed and what to chase.
5. `Remind everyone who's overdue` (or the **Remind overdue** button) chases every late payer at once.

You can verify invoices independently by signing in to the sandbox business
account at https://www.sandbox.paypal.com/.

## Configuration

| Variable | Required | Description |
|---|---|---|
| `PAYPAL_CLIENT_ID` | yes | Sandbox REST app client id |
| `PAYPAL_CLIENT_SECRET` | yes | Sandbox REST app secret |
| `DATABASE_URL` | yes | Postgres connection string |
| `PAYPAL_ENV` | no | `sandbox` (default) or `live` |
| `GEMINI_API_KEY` | yes | Google Gemini API key |
| `GEMINI_MODEL` | no | Defaults to `gemini-flash-lite-latest` |
| `DEFAULT_CURRENCY` | no | Default invoice currency (defaults to USD) |
| `PORT` | no | Defaults to `3000` |

## Notes

- Everything runs on the PayPal sandbox, so no real money moves.
- All accounts share one PayPal sandbox business account. The server checks who owns
  an invoice before showing or changing it.
- There is no email verification or password reset yet.
- Conversation history is kept in memory per session and resets on restart.
- PayPal supports many invoice currencies (USD, EUR, GBP, AUD, CAD, SGD). It does
  not support INR, and the app will tell you so if you ask for it.

## License

[MIT](./LICENSE)
