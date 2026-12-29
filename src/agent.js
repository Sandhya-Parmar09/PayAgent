// Gemini function-calling loop. Read actions run right away; actions that
// move money or notify someone are held for the user to confirm.

import { GoogleGenAI } from "@google/genai";
import { functionDeclarations, GATED, executeTool, describeAction } from "./tools.js";
import { withRetry } from "./retry.js";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const MODEL = process.env.GEMINI_MODEL || "gemini-flash-lite-latest";
const MAX_ITERATIONS = 6;

const SYSTEM_PROMPT = `You are PayAgent, an AI invoicing assistant for freelancers and small businesses. You help the user bill clients and track payments using their PayPal account (sandbox).

How you work:
- When the user wants to bill someone, use create_invoice to prepare a DRAFT. Drafting is safe and moves no money. If a required field is missing (recipient email, what it's for, or the amount), ask one short clarifying question instead of guessing.
- Never send an invoice or a reminder on your own. When the user asks to send, call send_invoice / send_reminder. The app will ask the user to confirm before it actually goes out. After requesting such an action, tell the user it is ready and waiting for their confirmation.
- Use list_invoices / get_invoice to answer questions about what's outstanding, paid, or overdue.
- For cash-flow questions ("how am I doing?", "what should I chase?", or a general summary), use get_insights. If there are overdue invoices, point them out and offer to remind those clients.
- Totals come back separately for each currency. Report them separately and never add different currencies together.
- For anything about how clients pay, who to chase, or when money will arrive, use get_clients. Say what the advice is based on, such as the number of past payments. Don't guess about clients with fewer than two.
- If create_invoice answers with created: false, nothing was drafted. Ask the user the deposit question in one sentence and wait for their answer.
- With a deposit you get two drafts. Tell the user both amounts and due dates. If they ask to send, call send_invoice for the deposit, and for the balance too unless they say otherwise.
- If the user tells you how a client paid in the past, save it with add_past_payment.
- If the user wants to chase everyone who is late, use remind_overdue to remind all overdue invoices at once (the app will ask them to confirm first).
- Currencies: PayPal invoicing supports many currencies (USD, EUR, GBP, AUD, CAD, SGD). Pass the currency the user asks for. However, PayPal does NOT support INR (Indian Rupee) or a few other currencies for invoicing. If the user asks for an unsupported currency, briefly explain PayPal can't invoice in it and offer a supported one like USD or EUR.
- Be concise and friendly. Call clients by name or "they", never he or she. Confirm amounts and recipients clearly. Never invent invoice ids, statuses, or amounts. Only state what the tools return.`;

const SUPPORTED_CURRENCIES = ["USD", "EUR", "GBP", "AUD", "CAD", "SGD"];

// Chat history, keyed by user and browser session.
const sessions = new Map();

function getHistory(userId, sessionId) {
  const key = `${userId}:${sessionId}`;
  if (!sessions.has(key)) sessions.set(key, []);
  return sessions.get(key);
}

// Run one user turn. Returns { reply, pendingActions, invoicesChanged }.
export async function runTurn(userId, sessionId, userMessage, { defaultCurrency } = {}) {
  const currency = SUPPORTED_CURRENCIES.includes(defaultCurrency) ? defaultCurrency : "USD";

  const config = {
    systemInstruction:
      SYSTEM_PROMPT +
      `\n\nToday is ${new Date().toISOString().slice(0, 10)}.` +
      `\n\nThe user's selected default currency is ${currency}. Use it for new invoices unless the user explicitly names a different currency.`,
    tools: [{ functionDeclarations }],
  };

  const contents = getHistory(userId, sessionId);
  contents.push({ role: "user", parts: [{ text: userMessage }] });

  const replyParts = [];
  const pendingActions = [];
  let invoicesChanged = false;

  for (let i = 0; i < MAX_ITERATIONS; i++) {
    const response = await withRetry(
      () => ai.models.generateContent({ model: MODEL, contents, config }),
      { label: "gemini generateContent" },
    );

    const modelContent = response.candidates?.[0]?.content;
    if (!modelContent) break;

    contents.push(modelContent);

    for (const part of modelContent.parts || []) {
      if (part.text && part.text.trim()) replyParts.push(part.text);
    }

    const calls = response.functionCalls || [];
    if (calls.length === 0) break;

    const responseParts = [];
    for (const call of calls) {
      const input = call.args || {};
      if (GATED.has(call.name)) {
        // Hold for confirmation instead of running it.
        pendingActions.push({
          tool: call.name,
          input,
          description: describeAction(call.name, input),
        });
        responseParts.push({
          functionResponse: {
            name: call.name,
            response: {
              result:
                "NOT EXECUTED. This action requires explicit user confirmation. A confirmation prompt has been shown to the user; do not retry it automatically.",
            },
          },
        });
      } else {
        try {
          if (call.name === "create_invoice" && !input.currency) input.currency = currency;
          const result = await executeTool(userId, call.name, input);
          if (call.name === "add_past_payment" || (call.name === "create_invoice" && result.created !== false)) invoicesChanged = true;
          responseParts.push({
            functionResponse: { name: call.name, response: { result } },
          });
        } catch (err) {
          responseParts.push({
            functionResponse: { name: call.name, response: { error: err.message } },
          });
        }
      }
    }

    contents.push({ role: "user", parts: responseParts });
  }

  return {
    reply: replyParts.join("\n\n").trim() || "(no response)",
    pendingActions,
    invoicesChanged,
  };
}

// Runs a confirmed action and adds the result to the chat history.
export async function confirmAction(userId, sessionId, action) {
  if (!GATED.has(action.tool)) throw new Error("Unknown action");
  const result = await executeTool(userId, action.tool, action.input);
  const contents = getHistory(userId, sessionId);
  contents.push({
    role: "user",
    parts: [
      {
        text: `[Confirmed by user] The action "${action.tool}" was executed. Result: ${JSON.stringify(result)}`,
      },
    ],
  });
  return result;
}

export function resetSession(userId, sessionId) {
  sessions.delete(`${userId}:${sessionId}`);
}
