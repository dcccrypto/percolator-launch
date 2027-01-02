// Writes the program files that devnet runs into a folder, and stops unless each one has the hash in real-rows.json.
//   node fetch.mjs <folder> [<folder for the next files>]
// Public devnet RPC, no key. A program that was upgraded on devnet no longer matches: put the new length and hash in the list, in the change that goes with that program.
// The second folder gets the same files with those of the list's `next` in their place: programs that are built and not on devnet yet, each taken by its hash too. Once they are on devnet, their length and hash go into `programs` and `next` goes.
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";

const LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";
const HEADER = 45; // of an upgradeable program's data account: the state (4), the slot of the last deploy (8), the upgrade authority (1 + 32)

/** `account` as getMultipleAccounts gives it (base64), `pin` an entry of the list. Returns the program file, or throws with what is there. */
export function programFile(pin, account) {
  if (!account) throw new Error(`${pin.name}: devnet has no account ${pin.programData}`);
  if (account.owner !== LOADER) throw new Error(`${pin.name}: ${pin.programData} is not owned by the upgradeable loader`);
  const data = Buffer.from(account.data[0], "base64");
  if (data.length < HEADER || data.readUInt32LE(0) !== 3) throw new Error(`${pin.name}: ${pin.programData} is not a program data account`);
  const body = data.subarray(HEADER), file = body.subarray(0, pin.len), sha256 = createHash("sha256").update(file).digest("hex");
  if (file.length !== pin.len || sha256 !== pin.sha256 || body.subarray(pin.len).some((b) => b !== 0)) {
    throw new Error(`${pin.name}: devnet runs another build than the list names (list ${pin.len} bytes ${pin.sha256}; devnet's first ${file.length} of ${body.length} bytes ${sha256})`);
  }
  return { file, slot: Number(data.readBigUInt64LE(4)) };
}

/** `packed` as the repository holds it (gzip), `pin` an entry of the list's `next`. Returns the program file, or throws with what is there. */
export function nextFile(pin, packed) {
  const file = gunzipSync(packed), sha256 = createHash("sha256").update(file).digest("hex");
  if (file.length !== pin.len || sha256 !== pin.sha256) throw new Error(`${pin.name}: another file than the list names (list ${pin.len} bytes ${pin.sha256}; there ${file.length} bytes ${sha256})`);
  return file;
}

async function download(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (attempt >= 6) throw new Error(`${url}: ${e.message}`);
      await new Promise((r) => setTimeout(r, attempt * 5_000));
    }
  }
}

async function read(url, keys) {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMultipleAccounts", params: [keys, { encoding: "base64", commitment: "finalized" }] });
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(60_000) });
      const json = await res.json();
      if (!res.ok || json.error || json.result?.value?.length !== keys.length) throw new Error(`HTTP ${res.status} ${JSON.stringify(json.error ?? "short answer")}`);
      return json.result.value;
    } catch (e) {
      if (attempt >= 6) throw e;
      console.log(`devnet did not answer (${e.message}); again in ${attempt * 5} s`);
      await new Promise((r) => setTimeout(r, attempt * 5_000));
    }
  }
}

async function main(out, nextOut) {
  const { programs, next } = JSON.parse(readFileSync(new URL("./real-rows.json", import.meta.url), "utf8"));
  mkdirSync(out, { recursive: true });
  const accounts = await read(process.env.DEVNET_RPC_URL || "https://api.devnet.solana.com", programs.map((p) => p.programData));
  const bad = [];
  programs.forEach((pin, i) => {
    try {
      const { file, slot } = programFile(pin, accounts[i]);
      writeFileSync(join(out, `${pin.name}.so`), file);
      console.log(`${pin.name}.so ${pin.sha256} (${file.length} bytes, deployed at slot ${slot})`);
    } catch (e) { bad.push(e.message); }
  });
  if (bad.length) throw new Error(bad.join("\n"));
  if (!nextOut || !next) return;
  mkdirSync(nextOut, { recursive: true });
  for (const { name } of programs) copyFileSync(join(out, `${name}.so`), join(nextOut, `${name}.so`));
  for (const pin of next.programs) {
    writeFileSync(join(nextOut, `${pin.name}.so`), nextFile(pin, await download(pin.url)));
    console.log(`next: ${pin.name}.so ${pin.sha256} (${pin.len} bytes, ${next.name})`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv[2]) throw new Error("usage: node fetch.mjs <folder> [<folder for the next files>]");
  await main(process.argv[2], process.argv[3]);
}
