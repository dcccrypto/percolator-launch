// Entry of __tests__/engine/browser-bundle.test.ts: the engine / add-on code the /lean page ships to the browser.
import * as lean from "@percolator/lean";
import * as plans from "@/lib/engine/addons/launcher/plans";
import * as rc from "@/lib/engine/addons/views/rc";
import * as funding from "@/lib/engine/addons/views/funding";
import * as errors from "@/lib/engine/addons/errors";
import * as deployment from "@/lib/engine/addons/deployment";
import * as stake from "@/lib/engine/addons/earn/stake";
import { LeanAdapter } from "@/lib/engine/lean";
export { lean, plans, rc, funding, errors, deployment, stake, LeanAdapter };
