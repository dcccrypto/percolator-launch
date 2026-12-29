/** Lays pictures of a page out in a real browser with the app's own CSS and answers where the buttons stand. In: a file with { width, height, touch, pictures: { name: html } }. Out: { name: { testid: [x, y, width, height] } } */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const app = join(dirname(fileURLToPath(import.meta.url)), "../.."), dir = process.argv[2], asked = JSON.parse(readFileSync(join(dir, "in.json"), "utf8"));
const chrome = [process.env.CHROME_BIN, "/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((x) => x && existsSync(x)); if (!chrome) throw new Error("no browser: set CHROME_BIN");
const need = createRequire(join(app, "package.json")), tailwind = need("@tailwindcss/postcss"), postcss = createRequire(need.resolve("@tailwindcss/postcss"))("postcss");
writeFileSync(join(dir, "words.html"), Object.values(asked.pictures).join("\n").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
const from = readFileSync(join(app, "app/globals.css"), "utf8"), only = from.replace('@import "tailwindcss";', `@import "tailwindcss" source(none);\n@source "${join(dir, "words.html")}";`); if (only === from) throw new Error("globals.css imports tailwind in another way now");
const { css } = await postcss([tailwind({ base: app, optimize: false })]).process(only, { from: join(app, "app/globals.css") });
// the app's own letters, as app/layout.tsx loads them: with others the words are of another width, and wrap elsewhere
const faces = [...readFileSync(join(app, "app/layout.tsx"), "utf8").matchAll(/localFont\(\{ src: "(.+?)", variable: "(.+?)", weight: "(.+?)"/g)]; if (faces.length < 3) throw new Error("app/layout.tsx loads its letters in another way now");
const letters = faces.map(([, src, name, weight]) => `@font-face{font-family:"f${name}";font-weight:${weight};src:url(data:font/woff2;base64,${readFileSync(join(app, "app", src)).toString("base64")})}:root{${name}:"f${name}"}`).join("\n");
// a finger has the rules for a finger; this browser has none
const styles = asked.touch ? css.replace(/@media \(pointer: ?coarse\)/g, "@media all") : css; if (asked.touch && styles === css) throw new Error("the rules for a finger are written in another way now");
const measure = `for (const f of document.fonts) await f.load(); const out = {}, data = JSON.parse(document.getElementById("data").textContent); for (const [name, html] of Object.entries(data)) { const at = document.getElementById("page"); at.innerHTML = html; out[name] = {}; for (const b of at.querySelectorAll("button[data-testid]")) { const r = b.getBoundingClientRect(); if (r.width && getComputedStyle(b).visibility === "visible") out[name][b.dataset.testid] = [r.x, r.y, r.width, r.height].map(Math.round); } } parent.postMessage(JSON.stringify(out), "*");`;
// a frame, for a window is never narrower than 500
writeFileSync(join(dir, "frame.html"), `<!doctype html><body><pre id="said"></pre><script>onmessage = (e) => { document.getElementById("said").textContent = e.data; };</script><iframe src="page.html" style="border:0;width:${asked.width}px;height:${asked.height}px"></iframe></body>`);
writeFileSync(join(dir, "page.html"), `<!doctype html><html data-theme="dark"><head><meta charset="utf-8"><style>${styles}\n${letters}\n*{animation:none!important;transition:none!important}</style></head><body class="text-body"><div id="page"></div><script type="application/json" id="data">${JSON.stringify(asked.pictures).replace(/</g, "\\u003c")}</script><script type="module">${measure}</script></body></html>`);
const dom = execFileSync(chrome, ["--headless=new", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", `--user-data-dir=${join(dir, "profile")}`, "--window-size=1600,1000", "--virtual-time-budget=5000", "--dump-dom", `file://${join(dir, "frame.html")}`], { encoding: "utf8", maxBuffer: 1 << 28, timeout: 60_000, stdio: ["ignore", "pipe", "ignore"] });
const said = /<pre id="said">(.*?)<\/pre>/s.exec(dom); if (!said?.[1]) throw new Error("the browser measured nothing"); process.stdout.write(said[1]);
