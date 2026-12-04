import assert from "node:assert/strict";
import test from "node:test";
import { buildPrompts, formatDates, invoiceAmounts, SAMPLE_PRESCRIPTION, SOURCE_INVOICE, type Prescription } from "../src/lib/prescriptions";
import { createDefaultWorkspace, planGeneration } from "../src/lib/local-store";
import { renameRecord } from "../src/lib/record-activity";

const rx: Prescription = {
  right: { sph: "-2.25", cyl: "-2.00", axis: "105" },
  left: { sph: "-2.00", cyl: "-2.25", axis: "110" },
  pd: "62.5",
};
const SAMPLE_INVOICE = 6873;

/**
 * Reads the replaced figures back out of a generated Prompt 1. The frame sentence is
 * only printed when the frame price differs from the 300 on the image, so it defaults to 300.
 */
function readAmounts(promptOne: string) {
  const frame = /Change all the "300" values into "(\d+)" in rate price/.exec(promptOne);
  const lens = /Change all the "200" values into "(\d+)" in rate price/.exec(promptOne);
  const total = /And change all "500" values into "(\d+)"/.exec(promptOne);
  const words = /Also change "Five Hundred SAR" to "([A-Za-z ]+ SAR)"/.exec(promptOne);
  assert.ok(lens && total && words, "prompt 1 replaces lens, total and the words");
  return { frame: frame ? Number(frame[1]) : SOURCE_INVOICE.framePrice, lens: Number(lens[1]), total: Number(total[1]), words: words[1] };
}

test("the sample invoice reproduces the supplied prompt and its amounts", () => {
  const amounts = invoiceAmounts(SAMPLE_INVOICE);
  // The reference prompt only changes "200" and "500": the frame stays at its printed
  // 300, so the invoice still adds up (300 + 150 = 450).
  assert.deepEqual(amounts, { frame: 300, lens: 150, total: 450, words: "Four Hundred Fifty SAR" });
  const { promptOne } = buildPrompts({ name: "BALA KUMAR SENTHAMARAI KANNAN", date: "2026-12-01", invoiceNumber: SAMPLE_INVOICE, remark: "Photochromic", prescription: rx });
  // The sentence the sample asks for is present word for word...
  assert.ok(promptOne.includes('Change all the "200" values into "150" in rate price, taxable amount and total section. And change all "500" values into "450".'),
    "the sample's 200 -> 150 / 500 -> 450 sentence is kept word for word");
  assert.ok(promptOne.includes('Also change "Five Hundred SAR" to "Four Hundred Fifty SAR".'));
  assert.deepEqual(readAmounts(promptOne), { frame: 300, lens: 150, total: 450, words: "Four Hundred Fifty SAR" });
});

test("every invoice adds up: frame + lens = total, in range, ending in zero, words match", () => {
  const ONE_TO_NINETEEN = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven "]; // spot list only
  assert.equal(ONE_TO_NINETEEN[5], "Five");
  const totals = new Set<number>();
  for (let invoice = 1; invoice <= 5000; invoice++) {
    const amounts = invoiceAmounts(invoice);
    assert.equal(amounts.frame + amounts.lens, amounts.total, `#${invoice}: frame + lens = total`);
    assert.ok(amounts.total > 400 && amounts.total < 600, `#${invoice}: total ${amounts.total} is strictly between 400 and 600`);
    assert.equal(amounts.total % 10, 0, `#${invoice}: total ${amounts.total} ends in zero`);
    assert.ok(amounts.frame > 0 && amounts.lens > 0, `#${invoice}: both lines are positive`);
    assert.equal(amounts.frame % 10, 0, `#${invoice}: frame price ends in zero`);
    assert.equal(amounts.lens % 10, 0, `#${invoice}: lens price ends in zero`);
    assert.match(amounts.words, /^[A-Z][A-Za-z]+( [A-Z][A-Za-z]+)* SAR$/, `#${invoice}: "${amounts.words}" is written in words`);
    assert.ok(!/^\d/.test(amounts.words), "the total is never left as digits");
    totals.add(amounts.total);
  }
  const sorted = [...totals].sort((a, b) => a - b);
  assert.deepEqual(sorted, [420, 440, 450, 460, 480, 500, 510, 520, 530, 540, 550]);
  for (const round of [450, 500, 550]) assert.ok(sorted.includes(round), `${round} (round) occurs`);
  for (const nonRound of [420, 480, 510, 530]) assert.ok(sorted.includes(nonRound), `${nonRound} (non-round) occurs`);
});

test("the printed source invoice is described exactly", () => {
  assert.deepEqual(SOURCE_INVOICE, { framePrice: 300, lensPrice: 200, total: 500 });
  assert.equal(SOURCE_INVOICE.framePrice + SOURCE_INVOICE.lensPrice, SOURCE_INVOICE.total, "300 + 200 = 500 on the image");
  // Its own total in words is what the prompt replaces.
  assert.equal(invoiceAmounts(0).words.length > 0, true);
});

test("the same total is written in words exactly as the invoice prints it", () => {
  const expected: Record<number, string> = {
    420: "Four Hundred Twenty SAR", 440: "Four Hundred Forty SAR", 450: "Four Hundred Fifty SAR",
    460: "Four Hundred Sixty SAR", 480: "Four Hundred Eighty SAR", 500: "Five Hundred SAR",
    510: "Five Hundred Ten SAR", 520: "Five Hundred Twenty SAR", 530: "Five Hundred Thirty SAR",
    540: "Five Hundred Forty SAR", 550: "Five Hundred Fifty SAR", 590: "Five Hundred Ninety SAR",
  };
  for (const [total, words] of Object.entries(expected)) {
    const invoice = [...Array(2000).keys()].map((n) => n + 1).find((n) => invoiceAmounts(n).total === Number(total));
    if (invoice !== undefined) assert.equal(invoiceAmounts(invoice).words, words, `${total} in words`);
  }
  // "Five Hundred SAR" (the printed total) maps to itself at 500.
  assert.equal(SOURCE_INVOICE.total, 500);
});

test("neighbouring invoices always differ, whatever else changes", () => {
  for (let invoice = 1; invoice <= 5000; invoice++) {
    const a = invoiceAmounts(invoice);
    const b = invoiceAmounts(invoice + 1);
    assert.notEqual(a.total, b.total, `#${invoice} and #${invoice + 1} have different totals`);
    assert.notEqual(a.frame, b.frame, `#${invoice} and #${invoice + 1} have different frame prices`);
  }
});

test("amounts depend only on the invoice number, so edits never change the money", () => {
  const base = { date: "2026-12-01", invoiceNumber: SAMPLE_INVOICE, remark: "Photochromic", prescription: rx };
  const before = readAmounts(buildPrompts({ ...base, name: "Old Name" }).promptOne);
  const variants = [
    { ...base, date: "2026-12-02" }, { ...base, remark: "Blue cut" }, { ...base, prescription: SAMPLE_PRESCRIPTION },
  ];
  for (const variant of variants) assert.deepEqual(readAmounts(buildPrompts({ ...variant, name: "Old Name" }).promptOne), before);
  // A rename rebuilds both prompts and keeps every figure.
  const ws = createDefaultWorkspace();
  const record = planGeneration(ws, [{ name: "Old Name", date: base.date, remark: base.remark }])!.generations[0];
  const renamed = renameRecord(record, "BALA KUMAR SENTHAMARAI KANNAN")!;
  assert.deepEqual(readAmounts(renamed.promptOne), readAmounts(record.promptOne));
  assert.ok(renamed.promptOne.includes("Buyer: MD AMAN ULLAH to Buyer: BALA KUMAR SENTHAMARAI KANNAN"));
});

test("prompt 1 follows the sample layout; prompt 2 is untouched", () => {
  const { promptOne, promptTwo } = buildPrompts({ name: "BALA KUMAR SENTHAMARAI KANNAN", date: "2026-12-01", invoiceNumber: SAMPLE_INVOICE, remark: "Photochromic", prescription: rx });
  const dates = formatDates("2026-12-01");
  assert.equal(dates.serial, "01122026");
  assert.match(promptOne, /^Keep the text size, font style, and position the exact same\. only change these texts:/);
  assert.match(promptOne, /Buyer: MD AMAN ULLAH to Buyer: BALA KUMAR SENTHAMARAI KANNAN/);
  assert.match(promptOne, /2578 to 6873/);
  assert.match(promptOne, /131120262578 to 011220266873/);
  assert.match(promptOne, /change the date next to Invoice Date : 01\/12\/2026/);
  assert.match(promptOne, /and change the bottom R and L section of optical value\./);
  assert.match(promptOne, /R\/E {9}-2\.25 {5}-2\.00 {4}105/);
  assert.match(promptOne, /L\/E {9}-2\.00 {5}-2\.25 {4}110/);
  assert.ok(promptOne.endsWith("please keep the aspect ratio of the image exact same."));
  // The amount block sits between the date line and the optical instruction, as in the sample.
  const dateLine = promptOne.indexOf("change the date next to Invoice Date");
  const amountLine = promptOne.indexOf('Change all the "200"');
  const opticalLine = promptOne.indexOf("and change the bottom R and L section");
  assert.ok(dateLine > -1 && amountLine > dateLine && opticalLine > amountLine);
  // The frame is unchanged for the sample, so no "300" -> "300" noise is printed.
  assert.ok(!promptOne.includes('"300" values into "300"'), "no redundant frame instruction");
  // Prompt 2 stays exactly as it was.
  assert.match(promptTwo, /^Keep the hand writing style, color contrast, image aspect ratio/);
  assert.match(promptTwo, /Name: MD AMAN ULLAH to BALA KUMAR SENTHAMARAI KANNAN/);
  assert.match(promptTwo, /P\.D {9}62\.5/);
  assert.match(promptTwo, /Make the remark "Photochromic"/);
  assert.ok(!promptTwo.includes("rate price"), "prompt 2 has no amount section");
});

test("batch generation gives every invoice its own, correct amounts", () => {
  const ws = createDefaultWorkspace();
  ws.queue = Array.from({ length: 6 }, (_, index) => ({ ...ws.queue[0], id: index + 1, prescription: SAMPLE_PRESCRIPTION }));
  const plan = planGeneration(ws, ["Asha", "Ben", "Cara", "Dana", "Eva", "Finn"].map((name) => ({ name, date: "2026-12-01", remark: "Photochromic" })), "batch:test")!;
  const seen = plan.generations.map((item) => {
    const amounts = readAmounts(item.promptOne);
    assert.equal(amounts.frame + amounts.lens, amounts.total, `#${item.invoiceNumber} adds up`);
    assert.ok(amounts.total > 400 && amounts.total < 600 && amounts.total % 10 === 0);
    return amounts.total;
  });
  // Only eleven totals fit the rules, so a long batch must reuse some of them; what the
  // rules guarantee is that neighbouring invoices never share one.
  for (let i = 1; i < seen.length; i++) assert.notEqual(seen[i], seen[i - 1], "neighbouring invoices in a batch differ");
  assert.ok(new Set(seen).size >= 5, "a 6-invoice batch uses at least 5 different totals");
});
