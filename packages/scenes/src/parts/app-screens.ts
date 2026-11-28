// Placeholder app screens for the phone, drawn once with Canvas2D in the brand's colours: a
// dashboard, an inbox and an insights chart. Replace them with real screenshots via options.
import { fontStack } from "@lumen-deck/engine";
import type { Palette } from "../util";

export const SCREEN_PX = { w: 720, h: 1560 };

type G = CanvasRenderingContext2D;

function rr(g: G, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
}

function chrome(g: G, pal: Palette, title: string, sub: string) {
  const { w, h } = SCREEN_PX;
  const bg = g.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, "#0d111b");
  bg.addColorStop(1, "#07090f");
  g.fillStyle = bg;
  g.fillRect(0, 0, w, h);
  const glow = g.createRadialGradient(w * 0.85, 120, 10, w * 0.85, 120, 520);
  glow.addColorStop(0, pal.accent + "55");
  glow.addColorStop(1, pal.accent + "00");
  g.fillStyle = glow;
  g.fillRect(0, 0, w, h);
  g.fillStyle = "#e9edf5";
  g.font = `600 30px ${fontStack("text")}`;
  g.fillText("9:41", 56, 72);
  g.fillRect(w - 120, 52, 52, 24);
  g.fillStyle = "#e9edf5aa";
  g.font = `600 30px ${fontStack("text")}`;
  g.fillText(sub, 48, 190);
  g.fillStyle = "#ffffff";
  g.font = `800 68px ${fontStack("display")}`;
  g.fillText(title, 46, 270);
  // Tab bar.
  g.fillStyle = "#ffffff10";
  g.fillRect(0, h - 150, w, 150);
  for (let i = 0; i < 4; i++) {
    g.fillStyle = i === 0 ? pal.accent : "#ffffff55";
    rr(g, 92 + i * 160, h - 112, 52, 52, 16);
    g.fill();
  }
  g.fillStyle = "#ffffffcc";
  rr(g, w / 2 - 110, h - 22, 220, 8, 4);
  g.fill();
}

function card(g: G, x: number, y: number, w: number, h: number, fill = "#141927") {
  g.fillStyle = fill;
  rr(g, x, y, w, h, 34);
  g.fill();
  g.strokeStyle = "#ffffff12";
  g.lineWidth = 2;
  g.stroke();
}

function tick(g: G, x: number, y: number, col: string) {
  g.fillStyle = col;
  g.beginPath();
  g.arc(x, y, 20, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = "#fff";
  g.lineWidth = 5;
  g.lineCap = "round";
  g.beginPath();
  g.moveTo(x - 9, y + 1);
  g.lineTo(x - 2, y + 8);
  g.lineTo(x + 10, y - 7);
  g.stroke();
}

function today(g: G, pal: Palette, name: string) {
  const { w } = SCREEN_PX;
  chrome(g, pal, "Good morning", "TUESDAY, MARCH 3");
  const grad = g.createLinearGradient(48, 330, w - 48, 640);
  grad.addColorStop(0, pal.accent);
  grad.addColorStop(1, pal.accent2);
  g.fillStyle = grad;
  rr(g, 48, 320, w - 96, 330, 40);
  g.fill();
  g.fillStyle = "#ffffffd0";
  g.font = `600 30px ${fontStack("text")}`;
  g.fillText(`${name} handled overnight`, 84, 392);
  g.fillStyle = "#fff";
  g.font = `800 150px ${fontStack("display")}`;
  g.fillText("128", 78, 560);
  g.font = `600 34px ${fontStack("text")}`;
  g.fillText("tasks · 0 need you", 84, 612);
  const rows = [["Rescheduled 3 visits", "#34c77b"], ["Answered 41 messages", "#34c77b"], ["Sent 12 reminders", "#34c77b"], ["1 approval waiting", pal.accent2]];
  rows.forEach(([t, c], i) => {
    const y = 700 + i * 150;
    card(g, 48, y, w - 96, 126);
    tick(g, 112, y + 63, c);
    g.fillStyle = "#eef1f7";
    g.font = `600 36px ${fontStack("text")}`;
    g.fillText(t, 160, y + 62);
    g.fillStyle = "#9aa3b8";
    g.font = `400 28px ${fontStack("text")}`;
    g.fillText(i === 3 ? "Tap to review" : "Done while you slept", 160, y + 100);
  });
}

function inbox(g: G, pal: Palette) {
  const { w } = SCREEN_PX;
  chrome(g, pal, "Inbox", "ALL CAUGHT UP");
  g.fillStyle = "#ffffff12";
  rr(g, 48, 310, w - 96, 72, 36);
  g.fill();
  g.fillStyle = "#8e97ad";
  g.font = `400 30px ${fontStack("text")}`;
  g.fillText("Search", 100, 356);
  const people = [["Dana K.", "Can I move my 10:30?", "Moved to Thu 9:30"], ["Omar B.", "Yes, thanks!", "Slot confirmed"], ["Lee S.", "Where do I park?", "Map sent"], ["Rina A.", "Need a receipt", "Receipt sent"], ["Avi M.", "Is Friday open?", "Booked Fri 8:00"], ["Noa T.", "Running 5 min late", "Team notified"]];
  const cols = [pal.accent, pal.accent2, "#34c77b", "#b48cff", "#ff7a9a", "#4fd1c5"];
  people.forEach(([who, msg, done], i) => {
    const y = 420 + i * 170;
    g.fillStyle = cols[i % cols.length];
    g.beginPath();
    g.arc(100, y + 60, 44, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#0b0d14";
    g.font = `800 34px ${fontStack("display")}`;
    g.textAlign = "center";
    g.fillText(who[0], 100, y + 72);
    g.textAlign = "left";
    g.fillStyle = "#f1f4f9";
    g.font = `600 34px ${fontStack("text")}`;
    g.fillText(who, 170, y + 46);
    g.fillStyle = "#a6aec1";
    g.font = `400 30px ${fontStack("text")}`;
    g.fillText(`“${msg}”`, 170, y + 88);
    g.fillStyle = "#34c77b";
    g.font = `600 26px ${fontStack("text")}`;
    g.fillText(`✓ ${done}`, 170, y + 128);
    g.fillStyle = "#ffffff10";
    g.fillRect(170, y + 154, w - 218, 2);
  });
}

function insights(g: G, pal: Palette) {
  const { w } = SCREEN_PX;
  chrome(g, pal, "Insights", "THIS WEEK");
  card(g, 48, 320, w - 96, 520);
  g.fillStyle = "#9aa3b8";
  g.font = `600 28px ${fontStack("text")}`;
  g.fillText("Hours saved", 88, 384);
  g.fillStyle = "#fff";
  g.font = `800 96px ${fontStack("display")}`;
  g.fillText("31.5", 84, 480);
  const pts = [0.2, 0.28, 0.25, 0.42, 0.38, 0.55, 0.62, 0.58, 0.74, 0.82, 0.9];
  const x0 = 88, x1 = w - 88, y0 = 790, y1 = 540;
  const px = (i: number) => x0 + ((x1 - x0) * i) / (pts.length - 1), py = (v: number) => y0 + (y1 - y0) * v;
  const fill = g.createLinearGradient(0, y1, 0, y0);
  fill.addColorStop(0, pal.accent + "88");
  fill.addColorStop(1, pal.accent + "00");
  g.beginPath();
  g.moveTo(px(0), y0);
  pts.forEach((v, i) => g.lineTo(px(i), py(v)));
  g.lineTo(px(pts.length - 1), y0);
  g.fillStyle = fill;
  g.fill();
  g.beginPath();
  pts.forEach((v, i) => (i ? g.lineTo(px(i), py(v)) : g.moveTo(px(i), py(v))));
  g.strokeStyle = pal.accent;
  g.lineWidth = 7;
  g.lineJoin = "round";
  g.stroke();
  const tiles = [["Replies", "412"], ["Bookings", "87"], ["No-shows", "−34%"], ["Rating", "4.9"]];
  tiles.forEach(([k, v], i) => {
    const x = 48 + (i % 2) * ((w - 96) / 2 + 12), y = 880 + Math.floor(i / 2) * 230;
    card(g, x, y, (w - 96) / 2 - 12, 206);
    g.fillStyle = "#9aa3b8";
    g.font = `600 28px ${fontStack("text")}`;
    g.fillText(k, x + 34, y + 62);
    g.fillStyle = i === 2 ? "#34c77b" : "#fff";
    g.font = `800 72px ${fontStack("display")}`;
    g.fillText(v, x + 30, y + 156);
  });
}

/** Three placeholder screens (720 × 1560) in the brand's colours. */
export function defaultScreens(pal: Palette, name: string): HTMLCanvasElement[] {
  return [today, inbox, insights].map((draw) => {
    const c = document.createElement("canvas");
    c.width = SCREEN_PX.w;
    c.height = SCREEN_PX.h;
    const g = c.getContext("2d")!;
    g.textBaseline = "alphabetic";
    draw(g, pal, name);
    return c;
  });
}
