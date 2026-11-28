// The scene gallery: a short launch story for an invented brand, using every scene and
// transition in @lumen-deck/scenes, with one chapter in Hebrew to prove right-to-left layout.
import { defineDeck } from "@lumen-deck/engine";
import { bigNumber, globeFlight, hologramBuild, kineticTitle, phoneReveal, stormToLogo, transitions, workStorm } from "@lumen-deck/scenes";
import { brand } from "./brand";

export default defineDeck({
  title: "Northwind",
  brand,
  background: "#04060c",
  transitions,
  scenes: [
    kineticTitle({
      id: "open",
      headline: "Monday, 9:00.",
      subline: "412 unread. Two people out sick.",
      background: "ink",
      notes: ["Start with the feeling everyone in the room knows: the week arriving all at once.", "Let the numbers sit. Nobody planned for this, and it happens every week."],
    }),
    stormToLogo({ id: "storm", enterWith: "inkWipe", copy: { tagline: "Calm, at any scale." } }),
    phoneReveal({ id: "phone", enterWith: "cloudDive" }),
    hologramBuild({ id: "blueprint", enterWith: "lightLeak" }),
    kineticTitle({
      id: "chapter-night",
      kicker: "פרק 2",
      headline: "משמרת הלילה",
      subline: "מה קורה כשכולם הולכים הביתה",
      background: "grid",
      enterWith: "glitchCut",
      notes: ["Chapter two, in Hebrew: the night shift.", "What happens when everyone goes home? Pause, then click."],
    }),
    workStorm({
      id: "night",
      enterWith: "dissolve",
      agents: [
        { name: "דורי", color: "#5fd4c4" }, { name: "ליבי", color: "#7aa2ff" }, { name: "תמרי", color: "#ffb25e" },
        { name: "גלי", color: "#c79bff" }, { name: "אורי", color: "#7ee08f" }, { name: "שקדי", color: "#ff8fa3" },
      ],
      story: [
        { agent: 0, label: "אימייל · 23:40", text: "״חשבונית 4471 באיחור של שלושה ימים״" },
        { agent: 1, label: "תנועות בבנק", text: "נמצאה העברה מה־23 בחודש" },
        { agent: 1, label: "הנהלת חשבונות", text: "שויכה לחשבונית 4471" },
        { agent: 0, label: "נשלחה תשובה · 23:44", text: "״שולם במלואו, הקבלה מצורפת״" },
        { agent: 0, label: "הלקוח · 23:51", text: "״מעולה, תודה רבה!״" },
      ],
      total: 1284,
      copy: { roster: "הכירו את משמרת הלילה.", story: "משימה אחת, מההתחלה ועד הסוף.", storm: "ואז את כולן.", stack: "בוצעו הלילה" },
      notes: [
        "Six agents, each with a name and a colour. They clock in when the team clocks out.",
        "One thread in full: an overdue invoice, the payment found, matched, answered, thanked. Nobody touched it.",
        "And then everything else. By morning, 1,284 tasks are done.",
      ],
    }),
    bigNumber({
      id: "hours",
      enterWith: "lightLeak",
      value: 31.5,
      decimals: 1,
      unit: "hrs",
      kicker: "Every week, per person",
      caption: "given back to the work that matters",
      sparkline: [3, 4, 3.6, 6, 7.5, 7, 11, 14, 13, 19, 24, 31.5],
      notes: ["Thirty-one and a half hours. Per person, every week.", "Twelve weeks of pilots: the curve only goes one way."],
    }),
    kineticTitle({
      id: "chapter-world",
      headline: "Everywhere at once.",
      subline: "Forty cities. One night.",
      background: "particles",
      enterWith: "inkWipe",
      notes: ["Chapter three: scale.", "Forty cities run on Northwind tonight."],
    }),
    globeFlight({ id: "globe", enterWith: "dissolve" }),
    kineticTitle({
      id: "close",
      kicker: "Northwind · March 3",
      headline: "Calm, at any scale.",
      subline: "Northwind runs the busywork, so your team doesn't have to.",
      background: "aurora",
      enterWith: "lightLeak",
      notes: ["Land the line. Say the date.", "Thank the room. Leave this up for questions."],
    }),
  ],
});
