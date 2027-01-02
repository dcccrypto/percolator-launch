import { ImageResponse } from "next/og";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { leanCluster } from "@/lib/engine/cluster";

/**
 * The picture of a shared link: app/opengraph-image/route.tsx, app/twitter-image/route.tsx and app/api/og/route.tsx serve it. It must not go back to a file app/opengraph-image.tsx: Next then puts that file's
 * picture into the start page over the one the page names (lib/seo.ts), and on a preview deployment under the address of the deployment.
 */
export const size = { width: 1200, height: 630 };

// the dark tokens of app/globals.css; a picture cannot read CSS variables
const BG = "#08080D", TEXT = "#E8E9F0", WARN = "#E5A100", WARN_LINE = "rgba(229,161,0,0.35)";

/** a build that names two networks gets no chip: the picture must render all the same */
const devnet = (): boolean => { try { return leanCluster() === "devnet"; } catch { return false; } };

/** a read failure falls back to the built-in font: crawlers must always get a picture */
async function fonts(): Promise<{ name: string; data: ArrayBuffer; weight: 700; style: "normal" }[] | undefined> {
  try {
    const buf = await readFile(join(process.cwd(), "app/fonts/og", "Outfit-Bold.ttf"));
    return [{ name: "Outfit", data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer, weight: 700, style: "normal" }];
  } catch {
    return undefined;
  }
}

export async function sharePicture(): Promise<Response> {
  // the coloured P (the same mark as logo-icon.png, which is only 64 px)
  const logo = `data:image/png;base64,${(await readFile(join(process.cwd(), "public/images/logo-mark.png"))).toString("base64")}`;
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "center", padding: "0 96px", backgroundColor: BG, color: TEXT, fontFamily: "Outfit" }}>
        <div style={{ display: "flex", alignItems: "center" }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={logo} width={118} height={98} alt="" />
          <div style={{ display: "flex", marginLeft: 24, fontSize: 80, letterSpacing: "-0.02em" }}>Percolator</div>
        </div>
        {/* one sentence, broken at its comma so no word stands alone */}
        <div style={{ display: "flex", flexDirection: "column", marginTop: 56, fontSize: 56, lineHeight: 1.3 }}>
          <div style={{ display: "flex" }}>Trade Solana tokens with leverage,</div>
          <div style={{ display: "flex" }}>or launch a market for one.</div>
        </div>
        {devnet() ? (
          <div style={{ display: "flex", alignSelf: "flex-start", marginTop: 56, padding: "12px 24px", border: `2px solid ${WARN_LINE}`, borderRadius: 8, color: WARN, fontSize: 30 }}>
            Devnet, test money
          </div>
        ) : null}
      </div>
    ),
    { ...size, fonts: await fonts() },
  );
}
