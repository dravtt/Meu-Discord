/**
 * Picks the useful numbers out of the text read from a photo of an invoice (Angola: Kwanza, NIF of 10 digits).
 * Everything here is a suggestion: the person always checks it before sending.
 */
export interface InvoiceGuess { amount?: string; dueDate?: string; nif?: string; supplier?: string; documentNumber?: string; items?: { name: string; qty: string }[]; iva?: string; subtotal?: string }

/** "1 250 000,00", "1.250.000,00" or "1,250,000.00" -> number of the value written. */
const MONEY = /(?<![\d.,])(\d{1,3}(?:[.\s ]\d{3})*,\d{2}|\d{1,3}(?:,\d{3})*\.\d{2}|\d+,\d{2})(?![\d])/g;
function amountToNumber(s: string): number {
  const t = s.replace(/[\s ]/g, '');
  const commaDecimal = /,\d{2}$/.test(t);
  return Number(commaDecimal ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, ''));
}
/** The way the form field wants it: no thousands separator, comma for cents. */
const formatAmount = (n: number) => n.toFixed(2).replace('.', ',');

const MONEY_ANY = /\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2}|\d{1,3}(?:,\d{3})*\.\d{2}/;
const iso = (y: number, m: number, d: number) => {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? date.toISOString().slice(0, 10) : undefined;
};

export function parseInvoice(raw: string): InvoiceGuess {
  const text = raw.replace(/\r/g, '');
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const guess: InvoiceGuess = {};

  // Amount: lines that talk about the total win; taxes, discounts and change lose; ties go to the bigger value.
  let best: { v: number; score: number } | null = null;
  for (const line of lines) {
    for (const mm of line.matchAll(MONEY)) {
      const v = amountToNumber(mm[1]);
      if (!(v > 0)) continue;
      const score = (/total|a\s*pagar|valor\s*(a\s*pagar|do\s*documento|l[ií]quido|cobrado)/i.test(line) ? 2 : 0)
        + (/total\s*(geral|a\s*pagar)|a\s*pagar/i.test(line) ? 1 : 0)
        + (/kz|akz|aoa|kwanza/i.test(line) ? 0.5 : 0)
        + (/subtotal|desconto|troco|entregue|recebido|\biva\b|imposto|taxa/i.test(line) ? -2 : 0);
      if (!best || score > best.score || (score === best.score && v > best.v)) best = { v, score };
    }
  }
  if (best) guess.amount = formatAmount(best.v);

  // IVA: the last value of each line that talks about IVA (one line per rate), added up. Subtotal: the line named so.
  let iva = 0; let hasIva = false;
  for (const line of lines) {
    if (!/\biva\b/i.test(line) || /total\s*a\s*pagar|incluid|isento/i.test(line)) continue;
    const vals = [...line.replace(/\d+(?:[.,]\d+)?\s*%/g, '').matchAll(MONEY)].map((mm) => amountToNumber(mm[1])).filter((v) => v > 0);
    if (vals.length) { iva += vals[vals.length - 1]; hasIva = true; }
  }
  if (hasIva) guess.iva = formatAmount(iva);
  for (const line of lines) {
    if (!/sub\s*-?\s*total|total\s*il[ií]quido|base\s*tribut/i.test(line)) continue;
    const vals = [...line.matchAll(MONEY)].map((mm) => amountToNumber(mm[1])).filter((v) => v > 0);
    if (vals.length) { guess.subtotal = formatAmount(vals[vals.length - 1]); break; }
  }

  // Date: the one next to "vencimento" / "pagar até"; otherwise the first valid date.
  const dates: { iso: string; venc: boolean }[] = [];
  for (const line of lines) {
    for (const mm of line.matchAll(/(\d{2})[\/.\-](\d{2})[\/.\-](\d{4})/g)) {
      const d = iso(Number(mm[3]), Number(mm[2]), Number(mm[1]));
      if (d) dates.push({ iso: d, venc: /venc|pagar\s*at[eé]|pagamento|prazo/i.test(line) });
    }
  }
  guess.dueDate = (dates.find((d) => d.venc) ?? dates[0])?.iso;

  // NIF: 10 digits, after the word NIF when there is one; otherwise a lone 10-digit number.
  const nif = /\bN\.?I\.?F\.?\b[^\d\n]{0,12}(\d{10})(?!\d)/i.exec(text) ?? /(?<![\d.,])(\d{10})(?![\d.,])/.exec(text);
  if (nif) guess.nif = nif[1];

  const named = /(?:designa[cç][aã]o\s*social|raz[aã]o\s*social|benefici[aá]rio|emitente|fornecedor|nome\s*empresarial)\s*[:\-]?\s*(.{4,60})/i.exec(text);
  if (named) guess.supplier = named[1].replace(/\s+(NIF|N\.I\.F|\d{6,}).*$/i, '').trim();
  else {
    for (const l of lines) {
      if (/descri[cç][aã]o|\bqtd\b|quant|pre[cç]o|total|cliente|\brua\b|avenida|morada|telefone/i.test(l)) continue;
      const head = l.replace(/\s+(fa[ct]*ura|data|vencimento|nif|n[º°o]\.?)\b.*$/i, '').trim();
      if ((head.match(/[A-Za-zÀ-ú]/g)?.length ?? 0) >= 6 && !/\d{4,}/.test(head)) { guess.supplier = head; break; }
    }
  }

  const doc = /(?:fa[ct]*ura|\bFT\b|\bFR\b|\bFS\b|\bVD\b|n[º°o]\.?|n[uú]mero)\s*[:\-]?\s*((?:[A-Z]{1,3}\s?)?\d{4}\/\d{1,8}|\d{3,12})/i.exec(text);
  if (doc) guess.documentNumber = doc[1].trim();

  const items = guessItems(lines);
  if (items.length) guess.items = items;
  return guess;
}

/**
 * Item lines of the invoice table: "Descrição  2  1 500,00  3 000,00".
 * A line counts when it starts with a description, has a small quantity and ends with money values.
 * It is the weakest guess of all, so the person always checks the list.
 */
function guessItems(lines: string[]): { name: string; qty: string }[] {
  const items: { name: string; qty: string }[] = [];
  for (const line of lines) {
    if (/total|subtotal|desconto|\biva\b|imposto|troco|entregue|recebido|n[uú]mero|data|nif|contribuinte|morada|telefone|descri[cç][aã]o\s+qt/i.test(line)) continue;
    const first = line.search(MONEY_ANY);
    if (first <= 0) continue;
    const head = line.slice(0, first).trim();
    const m = /^(?:\d{1,3}\s+)?(.*?[A-Za-zÀ-ú].*?)\s+(\d{1,4}(?:[.,]\d{1,3})?)\s*(?:un|unid|kg|cx|pc|pcs|l)?\.?$/i.exec(head);
    if (!m) continue;
    const name = m[1].replace(/[|_]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (name.length < 3 || (name.match(/[A-Za-zÀ-ú]/g)?.length ?? 0) < 3) continue;
    items.push({ name: name.slice(0, 100), qty: m[2].replace('.', ',') });
    if (items.length >= 30) break;
  }
  return items;
}
