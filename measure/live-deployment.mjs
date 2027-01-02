// prints the deployment description the live devnet build carries in its scripts (public addresses only), so that both builds here read what it reads
const LIVE = "https://devnet.percolator.trade";
const html = await (await fetch(`${LIVE}/create`)).text();
for (const m of html.matchAll(/src="(\/_next\/[^"]+\.js[^"]*)"/g)) {
  const js = await (await fetch(LIVE + m[1])).text();
  const end = js.indexOf('.trim()||void 0,"leanDeploymentUrl"');
  if (end < 0) continue;
  const start = js.lastIndexOf("'{", end);
  const text = js.slice(start + 1, end - 1);
  JSON.parse(text);
  process.stdout.write(text);
  process.exit(0);
}
throw new Error("no deployment description found in the live scripts");
