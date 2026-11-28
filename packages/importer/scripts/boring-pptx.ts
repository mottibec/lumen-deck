// Generates the "boring deck" fixture: eight slides for an invented company, Tidewater Analytics,
// built the way most corporate decks are (white background, title + bullets, a default bar
// chart, a KPI buried in a bullet, a screenshot, two columns of text, "Thank you").
//   npx tsx packages/importer/scripts/boring-pptx.ts [out.pptx]
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas } from "@napi-rs/canvas";
import PptxGenJS from "pptxgenjs";

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(process.argv[2] ?? `${here}/../../../examples/boring/boring.pptx`);

/** A flat "product screenshot": a dashboard with a tide chart and a berth table. */
function dashboardPng(): Buffer {
  const W = 1600, H = 900, c = createCanvas(W, H), g = c.getContext("2d");
  g.fillStyle = "#f4f6f9";
  g.fillRect(0, 0, W, H);
  g.fillStyle = "#1f3b5c";
  g.fillRect(0, 0, W, 72);
  g.fillStyle = "#ffffff";
  g.font = "bold 30px sans-serif";
  g.fillText("Tidewater Console", 32, 47);
  g.fillStyle = "#e3e8ef";
  g.fillRect(0, 72, 260, H - 72);
  g.fillStyle = "#4a5a70";
  g.font = "22px sans-serif";
  ["Overview", "Berths", "Tides", "Pilots", "Reports"].forEach((s, i) => g.fillText(s, 32, 130 + i * 56));
  g.fillStyle = "#ffffff";
  g.fillRect(300, 110, 820, 420);
  g.strokeStyle = "#2a7fd4";
  g.lineWidth = 5;
  g.beginPath();
  for (let x = 0; x <= 760; x += 8) {
    const y = 320 + 120 * Math.sin(x / 95) + 25 * Math.sin(x / 31);
    if (x === 0) g.moveTo(330 + x, y);
    else g.lineTo(330 + x, y);
  }
  g.stroke();
  g.fillStyle = "#4a5a70";
  g.font = "bold 24px sans-serif";
  g.fillText("Tide forecast, next 48 h", 330, 150);
  g.fillStyle = "#ffffff";
  g.fillRect(1150, 110, 410, 420);
  g.fillStyle = "#4a5a70";
  g.fillText("Berth windows", 1180, 150);
  g.font = "20px sans-serif";
  ["B1  06:10–09:40", "B2  07:30–11:00", "B3  12:15–15:50", "B4  13:00–16:20", "B5  18:45–21:30"].forEach((s, i) => {
    g.fillStyle = i % 2 ? "#ffffff" : "#eef2f7";
    g.fillRect(1170, 180 + i * 62, 370, 54);
    g.fillStyle = "#33445a";
    g.fillText(s, 1185, 214 + i * 62);
  });
  g.fillStyle = "#ffffff";
  g.fillRect(300, 560, 1260, 300);
  for (let i = 0; i < 12; i++) {
    g.fillStyle = i % 3 ? "#9cc3ea" : "#2a7fd4";
    const h = 60 + ((i * 37) % 170);
    g.fillRect(340 + i * 100, 830 - h, 60, h);
  }
  return c.toBuffer("image/png");
}

const pptx = new PptxGenJS();
pptx.layout = "LAYOUT_WIDE"; // 13.333 × 7.5 in
pptx.author = "Tidewater Analytics";
pptx.title = "Tidewater Analytics — Q4 Business Review";
const TITLE = { x: 0.6, y: 0.4, w: 12.1, h: 1.0, fontFace: "Arial", fontSize: 32, bold: true, color: "1F3B5C" } as const;
const BODY = { fontFace: "Arial", fontSize: 20, color: "333333" } as const;

// 1. Title
let s = pptx.addSlide();
s.addText("Tidewater Analytics", { x: 0.6, y: 2.4, w: 12.1, h: 1.3, fontFace: "Arial", fontSize: 48, bold: true, color: "1F3B5C", align: "center" });
s.addText("Q4 Business Review — FY2026", { x: 0.6, y: 3.8, w: 12.1, h: 0.7, ...BODY, fontSize: 24, align: "center", color: "666666" });
s.addNotes("Welcome everyone. This is our quarterly review: where we are, what we fixed, and what comes next.");

// 2. Agenda
s = pptx.addSlide();
s.addText("Agenda", TITLE);
s.addText(
  ["Where we are", "The problem we solve", "Revenue this year", "Customer results", "The product", "How we compare", "Next steps"].map((t) => ({ text: t, options: { bullet: true } })),
  { x: 0.8, y: 1.6, w: 11.5, h: 5.2, ...BODY, valign: "top" },
);
s.addNotes("Seven parts. We will move quickly through the first two.");

// 3. Problem
s = pptx.addSlide();
s.addText("The Problem", TITLE);
s.addText(
  [
    { text: "Port operators lose 11% of berth time waiting on uncertain tides", options: { bullet: true } },
    { text: "Tide forecasts are refreshed only twice a day", options: { bullet: true } },
    { text: "Pilots still plan arrivals with spreadsheets and radio calls", options: { bullet: true } },
  ],
  { x: 0.8, y: 1.6, w: 11.5, h: 4.5, ...BODY, valign: "top" },
);
s.addNotes("Every port we talked to had the same story: ships waiting at anchor because nobody trusts the tide window.");

// 4. Chart
s = pptx.addSlide();
s.addText("Quarterly Revenue ($K)", TITLE);
s.addChart(pptx.ChartType.bar, [{ name: "Revenue ($K)", labels: ["Q1", "Q2", "Q3", "Q4"], values: [420, 610, 880, 1240] }], {
  x: 1.2, y: 1.6, w: 10.9, h: 5.3, barDir: "col", showValue: true, chartColors: ["4472C4"], showLegend: false, catAxisLabelFontSize: 14, valAxisLabelFontSize: 12,
});
s.addNotes("Revenue almost tripled from Q1 to Q4. Q4 alone was 1.24 million.");

// 5. Results: the KPI buried in a bullet
s = pptx.addSlide();
s.addText("Customer Results", TITLE);
s.addText(
  [
    { text: "Deployed at 14 ports in 3 countries", options: { bullet: true } },
    { text: "Ports using Tidewater reduced average berth idle time by 37%", options: { bullet: true } },
    { text: "Measured over six months against the prior year", options: { bullet: { indent: 30 }, indentLevel: 1, fontSize: 16 } },
    { text: "Customer satisfaction remains high", options: { bullet: true } },
  ],
  { x: 0.8, y: 1.6, w: 11.5, h: 4.8, ...BODY, valign: "top" },
);
s.addNotes("The 37 percent is the number customers quote back to us. Say it slowly.");

// 6. Screenshot
s = pptx.addSlide();
s.addText("Our Dashboard", TITLE);
s.addImage({ data: `data:image/png;base64,${dashboardPng().toString("base64")}`, x: 1.9, y: 1.5, w: 9.5, h: 5.34 });
s.addText("Live tide forecast, berth windows and pilot schedule in one screen.", { x: 0.6, y: 6.9, w: 12.1, h: 0.4, ...BODY, fontSize: 12, color: "888888", align: "center" });
// No notes on this slide (the audit should flag it).

// 7. Two-column comparison
s = pptx.addSlide();
s.addText("Tidewater vs. Legacy Tools", TITLE);
s.addText("Legacy tools", { x: 0.8, y: 1.6, w: 5.6, h: 0.6, ...BODY, fontSize: 24, bold: true, color: "7F7F7F" });
s.addText(
  ["Forecasts twice a day", "Spreadsheets and radio", "No berth planning", "Weeks to onboard"].map((t) => ({ text: t, options: { bullet: true } })),
  { x: 0.8, y: 2.3, w: 5.6, h: 3.8, ...BODY, valign: "top" },
);
s.addText("Tidewater", { x: 6.9, y: 1.6, w: 5.6, h: 0.6, ...BODY, fontSize: 24, bold: true, color: "1F3B5C" });
s.addText(
  ["Forecasts every 10 minutes", "One shared live console", "Automatic berth windows", "Live in 5 days"].map((t) => ({ text: t, options: { bullet: true } })),
  { x: 6.9, y: 2.3, w: 5.6, h: 3.8, ...BODY, valign: "top" },
);
s.addNotes("Read the right column. Everything on the left is what our customers left behind.");

// 8. Thank you
s = pptx.addSlide();
s.addText("Thank you!", { x: 0.6, y: 2.4, w: 12.1, h: 1.2, fontFace: "Arial", fontSize: 44, bold: true, color: "1F3B5C", align: "center" });
s.addText("Questions?", { x: 0.6, y: 3.7, w: 12.1, h: 0.7, ...BODY, fontSize: 28, align: "center", color: "666666" });
s.addText("hello@tidewater.example", { x: 0.6, y: 4.6, w: 12.1, h: 0.5, ...BODY, fontSize: 16, align: "center", color: "888888" });
s.addNotes("Thank the room, then open for questions.");

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, (await pptx.write({ outputType: "nodebuffer" })) as Buffer);
console.log(out);
