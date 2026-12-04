export type EyeValues = {
  sph: string;
  cyl: string;
  axis: string;
};

export type Prescription = {
  right: EyeValues;
  left: EyeValues;
  pd: string;
};

export const DEFAULT_REMARK_PRESETS = ["Photochromic", "Blue cut", "Blue cut + Photochromic"];

/** How many prompts one batch may produce. */
export const MAX_BATCH = 50;

/** Words that only appear in headings or notes, never in a buyer's name. */
const HEADER_WORDS = new Set([
  "NAME", "NAMES", "BUYER", "BUYERS", "LIST", "INVOICE", "INVOICES", "DATE", "REMARK",
  "ORDER", "ORDERS", "SL", "NO", "SN", "PAGE", "SHEET", "TOTAL", "TOTALS", "QTY",
  "QUANTITY", "BELOW", "ABOVE", "DETAIL", "DETAILS", "ONLY", "ALL",
]);

/** Names are always stored and used in capitals, with runs of spaces closed up. */
export function normalizeName(value: string): string {
  return value.replace(/\s+/g, " ").trim().toUpperCase();
}

/**
 * Reads a pasted list of names and finds every real name in it.
 * Understands one name per line, comma/semicolon/tab separated lists, numbered
 * lists ("1. ARUN KUMAR"), bullets, quoted names and "Buyer:" style labels,
 * and skips blank lines, duplicates and anything that is clearly not a name.
 */
export function detectNames(input: string): string[] {
  if (!input.trim()) return [];
  const chunks = input.replace(/\r\n?/g, "\n").split(/[\n,;\t]+/);
  const seen = new Set<string>();
  const names: string[] = [];

  for (const chunk of chunks) {
    let text = chunk.trim();
    if (!text) continue;
    // Drop list numbering (1. / 2) / 3-), bullets and markdown headings.
    text = text.replace(/^(?:\d+\s*[.)\-:•]|[•*>\-–—]\s*|#+\s*)+/, "");
    // Drop "Buyer:", "Name:", "To:" style labels.
    text = text.replace(/^(?:buyer|name|to|customer|patient)\s*[:\-]\s*/i, "");
    // Drop surrounding quotes.
    text = text.replace(/^["'`“”]+|["'`“”]+$/g, "");
    text = normalizeName(text);
    if (!text || text.length < 2) continue;
    if (/\d/.test(text)) continue; // order numbers or phone-like junk
    if (/[\\/@#$%^&*_=+<>{}[\]|~]/.test(text)) continue;
    if (text.split(" ").length > 8) continue; // not a name
    // Skip heading or note lines such as "names", "invoice list below", "sl no".
    if (text.split(" ").every((word) => HEADER_WORDS.has(word))) continue;
    if (seen.has(text)) continue;
    seen.add(text);
    names.push(text);
  }
  return names.slice(0, MAX_BATCH);
}

export const SAMPLE_PRESCRIPTION: Prescription = {
  right: { sph: "-0.75", cyl: "+0.25", axis: "115" },
  left: { sph: "-1.00", cyl: "+0.50", axis: "110" },
  pd: "62.5",
};

const opticalValue = /^(?:[+-]?(?:\d+(?:\.\d+)?|\.\d+)|PL(?:ANO)?|DS)$/i;
const axis = /^\d{1,3}$/;
const pdPattern = /^\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)?$/;

function isValidPd(value: string): boolean {
  if (!pdPattern.test(value)) return false;
  return value.split("/").every((part) => Number(part.trim()) > 0);
}

function valuesFromParts(parts: string[]): EyeValues | null {
  if (
    parts.length !== 3 ||
    !opticalValue.test(parts[0]) ||
    !opticalValue.test(parts[1]) ||
    !axis.test(parts[2]) ||
    Number(parts[2]) > 180
  ) return null;
  return { sph: parts[0], cyl: parts[1], axis: parts[2] };
}

/** Parse pasted, repeated R/E, L/E, P.D blocks without changing the supplied number formatting. */
export function parsePrescriptions(input: string): { items: Prescription[]; errors: string[] } {
  const lines = input
    .replace(/\r\n?/g, "\n")
    .replace(/[−–—]/g, "-")
    .replace(/\u00a0/g, " ")
    .split("\n");
  const items: Prescription[] = [];
  const errors: string[] = [];
  let current: Partial<Prescription> = {};

  const addEye = (side: "right" | "left", parts: string[], line: number) => {
    const values = valuesFromParts(parts);
    if (!values) {
      errors.push(`Line ${line}: use SPH, CYL, AXIS (0-180).`);
    } else if (current[side]) {
      errors.push(`Line ${line}: duplicate ${side} eye before P.D.`);
    } else {
      current[side] = values;
    }
  };

  const addPd = (value: string, line: number) => {
    const clean = value.replace(/\s*\/\s*/g, "/").trim();
    if (!isValidPd(clean)) {
      errors.push(`Line ${line}: invalid P.D value.`);
    } else if (!current.right || !current.left) {
      errors.push(`Line ${line}: add R/E and L/E before P.D.`);
    } else {
      items.push({ right: current.right, left: current.left, pd: clean });
      current = {};
    }
  };

  // A whole set may sit on one line ("R/E ... L/E ... P.D ..."), so each line is cut before every L/E and P.D label
  // while keeping its original line number for error messages.
  const pieces = lines.flatMap((raw, index) =>
    raw
      .split(/[ \t]+(?=(?:L\s*\/\s*E|LE|LEFT|OS|P\s*\.?\s*D\.?)\b)/i)
      .map((text) => ({ line: text.trim(), lineNumber: index + 1 })),
  );
  for (const { line, lineNumber } of pieces) {
    if (!line || /^[-_=*\s]+$/.test(line)) continue;
    if (/\bSPH(?:ERE)?\b/i.test(line) && /\bCYL/i.test(line) && /\bAXIS\b/i.test(line)) continue;
    if (/^(?:prescription|entry|chunk)\s*#?\s*\d+\s*:?$/i.test(line)) continue;

    const eyeMatch = line.match(/^(R\s*\/\s*E|RE|RIGHT|OD|R|L\s*\/\s*E|LE|LEFT|OS|L)(?=\s|:|,|;|\||$)\s*[:=]?\s*(.*)$/i);
    if (eyeMatch) {
      const label = eyeMatch[1].toUpperCase().replace(/\s/g, "");
      const side = label.startsWith("R") || label === "OD" ? "right" : "left";
      addEye(side, eyeMatch[2].split(/[\s,;|]+/).filter(Boolean), lineNumber);
      continue;
    }

    const pdMatch = line.match(/^P\s*\.?\s*D\s*\.?\s*[:=]?\s*(.*)$/i);
    if (pdMatch) {
      addPd(pdMatch[1].trim(), lineNumber);
      continue;
    }

    const parts = line.split(/[\s,;|]+/).filter(Boolean);
    if (parts.length === 7 && Object.keys(current).length === 0) {
      const right = valuesFromParts(parts.slice(0, 3));
      const left = valuesFromParts(parts.slice(3, 6));
      if (right && left && isValidPd(parts[6])) {
        items.push({ right, left, pd: parts[6] });
      } else {
        errors.push(`Line ${lineNumber}: check 7-value row.`);
      }
    } else if (parts.length === 3) {
      addEye(!current.right ? "right" : "left", parts, lineNumber);
    } else if (parts.length === 1 && current.right && current.left) {
      addPd(parts[0], lineNumber);
    } else {
      errors.push(`Line ${lineNumber}: unrecognized format.`);
    }
  }

  if (current.right || current.left) errors.push("Last entry is incomplete (needs R/E, L/E, P.D).");
  if (!items.length && !errors.length && input.trim()) errors.push("No prescriptions found.");
  return { items, errors };
}

export function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function formatDates(value: string) {
  if (!isValidDate(value)) return { invoice: "DD/MM/YYYY", prescription: "DD-MM-YY", serial: "DDMMYYYY" };
  const [year, month, day] = value.split("-");
  return {
    invoice: `${day}/${month}/${year}`,
    prescription: `${day}-${month}-${year.slice(-2)}`,
    serial: `${day}${month}${year}`,
  };
}

/* -------------------------------------------------------------------------- *
 * Invoice amounts for Prompt 1
 *
 * The source invoice (Al Saeed Optical, Simplified Tax Invoice) has two lines:
 *
 *     1  Frame/Nos Frame   qty 1   rate 300.00   taxable 300.00   total 300.00
 *     2  Lens/Nos Lens     qty 1   rate 200.00   taxable 200.00   total 200.00
 *
 * followed by "Total (Excluding VAT) 500.00", "Total Amount / Total amount due
 * 500.00" and "Five Hundred SAR". VAT is 0 and the discount is 0.
 *
 * So the invoice only adds up when      frame + lens = total.
 * The prompt replaces every "300.00" with the frame price, every "200.00" with
 * the lens price and every "500.00" with the total, and rewrites the amount in
 * words to match. All three figures are derived together, so the printed
 * invoice is always mathematically correct.
 *
 * Requirements: the total is strictly above 400 and under 600 and ends in zero;
 * round (450, 500, 550) and non-round (420, 480, 510...) figures both occur;
 * neighbouring invoices get different amounts; a given invoice always produces
 * the same amounts (retries, renames and other devices stay consistent).
 * -------------------------------------------------------------------------- */

/** What the source invoice prints. */
export const SOURCE_INVOICE = Object.freeze({ framePrice: 300, lensPrice: 200, total: 500 });

export type InvoiceAmounts = {
  /** Line 1: Frame/Nos Frame. */
  frame: number;
  /** Line 2: Lens/Nos Lens. */
  lens: number;
  /** Total excluding VAT and total amount due (VAT and discount are both zero). */
  total: number;
  /** The same total written out, as printed under the table. */
  words: string;
};

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

/** 450 -> "Four Hundred Fifty" (no "and", matching the invoice's own "Five Hundred SAR"). */
function amountInWords(value: number): string {
  if (!Number.isInteger(value) || value < 0 || value >= 1000) throw new Error(`Cannot write ${value} in words.`);
  if (value === 0) return "Zero";
  const parts: string[] = [];
  const hundreds = Math.floor(value / 100);
  const rest = value % 100;
  if (hundreds) parts.push(`${ONES[hundreds]} Hundred`);
  if (rest < 20) { if (rest) parts.push(ONES[rest]); }
  else parts.push(TENS[Math.floor(rest / 10)] + (rest % 10 ? ` ${ONES[rest % 10]}` : ""));
  return parts.join(" ");
}

/**
 * The amounts each invoice gets, walked in order by `invoiceNumber % 16`.
 *
 * Each row is [frame, lens]; frame + lens is the invoice total. Every total is strictly
 * between 400 and 600 and ends in zero, and the table mixes round totals (500, 550)
 * with non-round ones (420, 440, 460, 480, 510, 520, 530). neighbouring rows never share
 * a total or a frame price, so consecutive invoices always differ, and the cycle visits
 * all eleven allowed totals.
 *
 * Slot 9 is the sample invoice: #6873 -> frame 300, lens 150, total 450, exactly the
 * "200 -> 150", "500 -> 450" of the reference prompt.
 */
const AMOUNT_CYCLE: ReadonlyArray<readonly [frame: number, lens: number]> = Object.freeze([
  [200, 300], // 0  500
  [120, 300], // 1  420
  [250, 300], // 2  550
  [140, 300], // 3  440
  [180, 300], // 4  480
  [110, 330], // 5  440
  [220, 320], // 6  540
  [160, 300], // 7  460
  [190, 360], // 8  550
  [300, 150], // 9  450  <- sample invoice (#6873)
  [130, 370], // 10 500
  [100, 350], // 11 450
  [240, 290], // 12 530
  [170, 340], // 13 510
  [210, 310], // 14 520
  [230, 280], // 15 510
]);

/**
 * Deterministic, varied, in-range amounts for one invoice.
 *
 * The invoice number alone chooses the pair, so neighbouring invoice numbers always
 * receive different amounts, and editing the date, remark, eye values or buyer name
 * never changes an invoice's money.
 */
export function invoiceAmounts(invoiceNumber: number): InvoiceAmounts {
  const count = AMOUNT_CYCLE.length;
  const number = Number.isFinite(invoiceNumber) ? Math.trunc(invoiceNumber) : 0;
  const step = ((number % count) + count) % count;
  const [frame, lens] = AMOUNT_CYCLE[step];
  const total = frame + lens;
  return { frame, lens, total, words: `${amountInWords(total)} SAR` };
}

/**
 * The amount substitutions of Prompt 1.
 *
 * The "200" -> lens and "500" -> total sentences keep the sample's wording and order.
 * The frame sentence is only written when the frame price actually differs from the
 * printed 300, because telling the editor to change "300" into "300" is noise.
 * The total in words is always rewritten, since the invoice prints it under the table.
 */
function amountInstructions(amounts: InvoiceAmounts): string {
  const sentences: string[] = [];
  if (amounts.frame !== SOURCE_INVOICE.framePrice) {
    sentences.push(`Change all the "${SOURCE_INVOICE.framePrice}" values into "${amounts.frame}" in rate price, taxable amount and total section.`);
  }
  sentences.push(
    `Change all the "${SOURCE_INVOICE.lensPrice}" values into "${amounts.lens}" in rate price, taxable amount and total section.`,
    `And change all "${SOURCE_INVOICE.total}" values into "${amounts.total}".`,
  );
  if (amounts.total !== SOURCE_INVOICE.total || amounts.lens !== SOURCE_INVOICE.lensPrice || amounts.frame !== SOURCE_INVOICE.framePrice) {
    sentences.push(`Also change "Five Hundred SAR" to "${amounts.words}".`);
  }
  return sentences.join(" ");
}

/**
 * Column spacing copies the original prompt character for character:
 * digits sit under SPH / CYL / AXIS and the sign hangs one column to the left.
 */
function prescriptionRows(prescription: Prescription) {
  const cell = (value: string, width: number) => {
    const text = /^[+-]/.test(value) ? value : ` ${value}`;
    return text.length < width ? text.padEnd(width) : `${text} `;
  };
  const row = (label: string, eye: EyeValues) => `${label}         ${cell(eye.sph, 10)}${cell(eye.cyl, 9)}${eye.axis}`;
  return `.            SPH       CYL     AXIS\n\n${row("R/E", prescription.right)}\n${row("L/E", prescription.left)}`;
}

export function buildPrompts({ name, date, invoiceNumber, remark, prescription }: {
  name: string;
  date: string;
  invoiceNumber: number;
  remark: string;
  prescription: Prescription;
}) {
  const dates = formatDates(date);
  const rows = prescriptionRows(prescription);
  const amounts = invoiceAmounts(invoiceNumber);
  // Prompt 1 only. Prompt 2 is intentionally left exactly as it was.
  const promptOne = `Keep the text size, font style, and position the exact same. only change these texts:\n\nBuyer: MD AMAN ULLAH to Buyer: ${name}\n\n2578 to ${invoiceNumber}\n131120262578 to ${dates.serial}${invoiceNumber}\n\nchange the date next to Invoice Date : ${dates.invoice}\n\n${amountInstructions(amounts)}\n\nand change the bottom R and L section of optical value.\n\n${rows}\n\nplease keep the aspect ratio of the image exact same.`;
  const promptTwo = `Keep the hand writing style, color contrast, image aspect ratio writing positive and style as is like as realistic as possible change only these (keep the negative values as negative matching the same position of "-" and maintain the value of ".") :\n\nName: MD AMAN ULLAH to ${name}\nKeep all letters of the name in capital letters.\n\n${rows}\nP.D         ${prescription.pd}\n\nDate : ${dates.prescription}\n\nkeep it realistic and quality a bit low quality. Keep the hand written remark and optometrist.\nMake the remark "${remark}"`;
  return { promptOne, promptTwo };
}
