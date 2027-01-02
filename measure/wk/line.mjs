// node line.mjs <port> <target> : a line of 1.6 Mbit/s, 150 ms there and back
import net from "node:net"; const [, , P, T] = process.argv, RATE = 200_000, HALF = 75; let free = 0;
net.createServer((a) => { const z = net.connect(+T, "127.0.0.1"); a.setNoDelay(); z.setNoDelay(); a.on("data", (d) => setTimeout(() => z.writable && z.write(d), HALF));
  z.on("data", (d) => { let left = 0; for (let i = 0; i < d.length; i += 4096) { const c = d.subarray(i, i + 4096), now = Date.now(); free = Math.max(free, now) + c.length / RATE * 1000; left++; setTimeout(() => { if (a.writable) a.write(c); if (--left === 0) z.resume(); }, free - now + HALF); } z.pause(); });
  const end = () => { a.destroy(); z.destroy(); free = 0; }; a.on("close", end); z.on("close", () => setTimeout(end, 5000)); a.on("error", end); z.on("error", end); }).listen(+P, "127.0.0.1");
