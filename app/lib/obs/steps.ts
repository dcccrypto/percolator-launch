/**
 * Where visitors stop: one count when a browser tab first reaches a step. What is sent is the step's name and one flag, "ours". No id of a visit, no address,
 * no cookie, no other service. Sent only where error reports are on (NEXT_PUBLIC_LEAN_ERROR_FALLBACK=1); counted by app/api/lean/count.
 * Our own walks and robots are marked, not dropped: a driven browser, a robot's user agent, or a browser that once opened the app with ?ours=1 (?ours=0 takes it back).
 * A browser of ours that was never marked counts as a stranger.
 */
export const STEPS = ["page", "wallet_asked", "wallet_connected", "faucet_pressed", "faucet_given", "market_opened", "order_pressed", "order_filled", "launch_begun", "market_made"] as const;
export type Step = (typeof STEPS)[number];
export const COUNT_PATH = "/api/lean/count";

const OURS_KEY = "perc.ours", STEP_KEY = "perc.step.";
const ROBOT = /bot\/|crawler|spider|slurp|headless|lighthouse|pingdom|uptimerobot|facebookexternalhit/i;
/** where storage is off */
const here = new Set<Step>();
let oursHere = false;

function ours(): boolean {
  const asked = new URLSearchParams(window.location.search).get("ours");
  if (asked === "1") oursHere = true; else if (asked === "0") oursHere = false;
  try {
    if (asked === "1") localStorage.setItem(OURS_KEY, "1"); else if (asked === "0") localStorage.removeItem(OURS_KEY);
    if (localStorage.getItem(OURS_KEY) === "1") oursHere = true;
  } catch { /* storage off: this page's own memory */ }
  return oursHere || navigator.webdriver === true || ROBOT.test(navigator.userAgent);
}

function reached(step: Step): boolean {
  if (here.has(step)) return true;
  here.add(step);
  try {
    if (sessionStorage.getItem(STEP_KEY + step)) return true;
    sessionStorage.setItem(STEP_KEY + step, "1");
  } catch { /* storage off */ }
  return false;
}

/** never throws, never waits, never tries again */
export function countStep(step: Step): void {
  try {
    if (process.env.NEXT_PUBLIC_LEAN_ERROR_FALLBACK !== "1" || typeof window === "undefined") return;
    const mine = ours();
    if (reached(step)) return;
    // keepalive: a press that leaves the page is still counted. No cookie goes with it, and of the page only the site's own name
    void fetch(COUNT_PATH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ step, ours: mine }), keepalive: true, credentials: "omit", referrerPolicy: "origin" }).catch(() => {});
  } catch { /* a count never breaks the app */ }
}

/** for tests */
export const resetSteps = (): void => { here.clear(); oursHere = false; };
