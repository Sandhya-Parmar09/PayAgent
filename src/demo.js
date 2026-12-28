import { executeTool } from "./tools.js";

const SAMPLES = [
  { recipientName: "Maya Fischer", recipientEmail: "maya@example.com", itemDescription: "Logo design", amount: 250, currency: "USD", dueDays: 10 },
  { recipientName: "Tom Reilly", recipientEmail: "tom@example.com", itemDescription: "Website copy", amount: 400, currency: "USD", dueDays: 3, then: ["send_invoice"] },
  { recipientName: "Lena Koch", recipientEmail: "lena@example.com", itemDescription: "Product photos", amount: 320, currency: "EUR", dueDays: 7, then: ["send_invoice", "mark_paid"] },
];

// Gives a guest a few real sandbox invoices so the dashboard isn't empty.
export async function addSamples(userId) {
  const results = await Promise.allSettled(
    SAMPLES.map(async ({ then = [], ...input }) => {
      const { id } = await executeTool(userId, "create_invoice", input);
      for (const tool of then) await executeTool(userId, tool, { invoiceId: id });
    }),
  );
  for (const r of results) if (r.reason) console.warn("Sample invoice failed:", r.reason.message);
}
