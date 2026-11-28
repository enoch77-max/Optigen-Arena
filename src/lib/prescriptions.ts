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
  const promptOne = `Keep the text size, font style, and position the exact same. only change these texts:\n\nBuyer: MD AMAN ULLAH to Buyer: ${name}\n\n2578 to ${invoiceNumber}\n131120262578 to ${dates.serial}${invoiceNumber}\n\nchange the date next to Invoice Date : ${dates.invoice}\n\nand change the bottom R and L section of optical value.\n\n${rows}\n\nplease keep the aspect ratio of the image exact same.`;
  const promptTwo = `Keep the hand writing style, color contrast, image aspect ratio writing positive and style as is like as realistic as possible change only these (keep the negative values as negative matching the same position of "-" and maintain the value of ".") :\n\nName: MD AMAN ULLAH to ${name}\nKeep all letters of the name in capital letters.\n\n${rows}\nP.D         ${prescription.pd}\n\nDate : ${dates.prescription}\n\nkeep it realistic and quality a bit low quality. Keep the hand written remark and optometrist.\nMake the remark "${remark}"`;
  return { promptOne, promptTwo };
}
