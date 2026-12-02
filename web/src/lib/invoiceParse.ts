/**
 * Picks the useful numbers out of the text read from a photo of an invoice or a boleto.
 * Everything here is a suggestion: the person always checks it before sending.
 */
export interface InvoiceGuess { amount?: string; dueDate?: string; cnpj?: string; supplier?: string; documentNumber?: string }

const MONEY = /(\d{1,3}(?:\.\d{3})*,\d{2})(?!\d)/g;
const toNumber = (s: string) => Number(s.replace(/\./g, '').replace(',', '.'));
const iso = (y: number, m: number, d: number) => {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? date.toISOString().slice(0, 10) : undefined;
};

/** Boleto "linha digitável" (47 digits): the due date and the amount are inside it. */
export function readBoletoLine(text: string, today = new Date()): { amount?: string; dueDate?: string } | null {
  const m = /(\d{5}[.\s]?\d{5}\s+\d{5}[.\s]?\d{6}\s+\d{5}[.\s]?\d{6}\s+\d\s+\d{14})/.exec(text);
  const digits = (m?.[1] ?? text.replace(/\D/g, '')).replace(/\D/g, '');
  if (digits.length !== 47) return null;
  const factor = Number(digits.slice(33, 37));
  const cents = Number(digits.slice(37, 47));
  const out: { amount?: string; dueDate?: string } = {};
  if (cents > 0) out.amount = (cents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false });
  if (factor > 0) {
    const base = Date.UTC(1997, 9, 7);
    let due = base + factor * 86400_000;
    // The factor starts over every 9000 days (the last time on 2025-02-22).
    while (due < today.getTime() - 3 * 365 * 86400_000) due += 9000 * 86400_000;
    out.dueDate = new Date(due).toISOString().slice(0, 10);
  }
  return out;
}

export function parseInvoice(raw: string, today = new Date()): InvoiceGuess {
  const text = raw.replace(/\r/g, '');
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const guess: InvoiceGuess = {};

  const boleto = readBoletoLine(text, today);
  if (boleto?.amount) guess.amount = boleto.amount;
  if (boleto?.dueDate) guess.dueDate = boleto.dueDate;

  if (!guess.amount) {
    // Amounts on lines that talk about the total win; otherwise the biggest amount on the page.
    const hint = /total|valor\s*(a\s*pagar|do\s*documento|l[ií]quido|cobrado)?|a\s*pagar|pagar/i;
    let best: { v: number; s: string; score: number } | null = null;
    for (const line of lines) {
      for (const mm of line.matchAll(MONEY)) {
        const v = toNumber(mm[1]);
        if (!(v > 0)) continue;
        const score = (hint.test(line) ? 2 : 0) + (/total/i.test(line) ? 1 : 0) + (/subtotal|desconto|troco|pago|recebido/i.test(line) ? -2 : 0);
        if (!best || score > best.score || (score === best.score && v > best.v)) best = { v, s: mm[1], score };
      }
    }
    if (best) guess.amount = best.s.replace(/\./g, '');
  }

  if (!guess.dueDate) {
    const dates: { iso: string; venc: boolean }[] = [];
    for (const line of lines) {
      for (const mm of line.matchAll(/(\d{2})[\/.\-](\d{2})[\/.\-](\d{4})/g)) {
        const d = iso(Number(mm[3]), Number(mm[2]), Number(mm[1]));
        if (d) dates.push({ iso: d, venc: /venc|pagar\s*at[eé]|pagamento/i.test(line) });
      }
    }
    guess.dueDate = (dates.find((d) => d.venc) ?? dates[0])?.iso;
  }

  const cnpj = /(\d{2})\.?(\d{3})\.?(\d{3})\/?(\d{4})-?(\d{2})/.exec(text);
  if (cnpj) guess.cnpj = `${cnpj[1]}.${cnpj[2]}.${cnpj[3]}/${cnpj[4]}-${cnpj[5]}`;

  const named = /(?:raz[aã]o\s*social|benefici[aá]rio|cedente|emitente|nome\s*empresarial)\s*[:\-]?\s*(.{4,60})/i.exec(text);
  if (named) guess.supplier = named[1].replace(/\s+(CNPJ|CPF|\d{2}\.).*$/i, '').trim();
  else guess.supplier = lines.find((l) => (l.match(/[A-Za-zÀ-ú]/g)?.length ?? 0) >= 6 && !/\d{4,}/.test(l));

  const doc = /(?:n[º°o]\.?|n[uú]mero|nota\s*fiscal|nf-?e?)\s*[:\-]?\s*(\d{3,12})/i.exec(text);
  if (doc) guess.documentNumber = doc[1];
  return guess;
}
