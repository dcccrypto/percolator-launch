/** Lists read cheaply say exactly what the library says: same rows, same errors, same calls. */
import { describe, expect, it } from "vitest";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { plainReads } from "@/lib/engine/plain-reads";
import { dedupeConnection } from "@/lib/engine/poll";

const key = () => Keypair.generate().publicKey.toBase58(), program = new PublicKey(key()), owner = program.toBase58();
const acc = (n: number, more: object = {}) => ({ data: [Buffer.alloc(40, n).toString("base64"), "base64"], executable: false, lamports: n * 1e9, owner, rentEpoch: 18446744073709552000, space: 40, ...more });
const answers = (body: object) => { const asked: unknown[] = []; const make = () => new Connection("http://node.test", { commitment: "confirmed", disableRetryOnRateLimit: true, fetch: (async (_u: string, i: { body: string }) => { const q = JSON.parse(i.body); asked.push([q.method, q.params]); return new Response(JSON.stringify({ jsonrpc: "2.0", id: q.id, ...body })); }) as never }); return { asked, make }; };
const said = async (p: Promise<unknown>) => { try { return { value: JSON.parse(JSON.stringify(await p)) }; } catch (e) { return { error: (e as Error).message, kind: (e as Error).constructor.name }; } };
const filters = [{ dataSize: 40 }, { memcmp: { offset: 8, bytes: owner } }];

const rows = [1, 2, 3].map((n) => ({ pubkey: key(), account: acc(n) })), ctx = (value: unknown) => ({ result: { context: { slot: 7, apiVersion: "3" }, value } });
const lists: [string, object][] = [
  ["rows", { result: rows }], ["none", { result: [] }], ["an error", { error: { code: -32005, message: "node is behind", data: { slots: 9 } } }],
  ["an error beside a result", { result: rows, error: { code: 1, message: "both" } }], ["no list", { result: null }], ["neither result nor error", {}], ["a list in a context", ctx(rows)], ["a row without a key", { result: [rows[0], { account: acc(1) }] }], ["a key that is none", { result: [{ pubkey: "0OIl", account: acc(1) }] }],
  ["an owner that is none", { result: [rows[0], { pubkey: key(), account: acc(1, { owner: "x" }) }] }], ["no lamports", { result: [{ pubkey: key(), account: acc(1, { lamports: undefined }) }] }], ["lamports as text", { result: [{ pubkey: key(), account: acc(1, { lamports: "5" }) }] }],
  ["another encoding", { result: [{ pubkey: key(), account: acc(1, { data: ["AAAA", "base58"] }) }] }], ["bare text", { result: [{ pubkey: key(), account: acc(1, { data: "AAAA" }) }] }], ["read by the node", { result: [{ pubkey: key(), account: acc(1, { data: { program: "spl-token", parsed: {}, space: 165 } }) }] }], ["an empty row", { result: [null] }],
];
const infos: [string, object][] = [
  ["accounts and one that is not there", ctx([acc(1), null, acc(3)])], ["none", ctx([])], ["an error", { error: { code: 429, message: "too many" } }], ["no context", { result: { value: [acc(1)] } }], ["no list", ctx(null)], ["undefined shape", { result: [acc(1)] }],
  ["a rent epoch that is none", ctx([acc(1), acc(2, { rentEpoch: null })])], ["executable as text", ctx([acc(1, { executable: "no" })])],
];

describe("the same as the library", () => {
  it.each(lists)("a program's accounts: %s", async (_n, body) => {
    const { asked, make } = answers(body), ask = (c: Connection) => said(c.getProgramAccounts(program, { commitment: "processed", filters }));
    const lib = await ask(make()), ours = await ask(plainReads(make()));
    expect(ours).toEqual(lib); expect(asked[1]).toEqual(asked[0]); expect(asked).toHaveLength(2);
  });
  it("also when the answer is asked for with its context, or without any setting", async () => {
    const a = answers(ctx(rows)), b = answers({ result: rows });
    const withCtx = (c: Connection) => said(c.getProgramAccounts(program, { withContext: true } as never)); expect(await withCtx(plainReads(a.make()))).toEqual(await withCtx(a.make()));
    expect(await said(plainReads(b.make()).getProgramAccounts(program))).toEqual(await said(b.make().getProgramAccounts(program))); expect(b.asked[1]).toEqual(b.asked[0]);
  });
  it.each(infos)("accounts by address: %s", async (_n, body) => {
    const { asked, make } = answers(body), keys = [1, 2, 3].map(() => new PublicKey(key()));
    for (const ask of [(c: Connection) => said(c.getMultipleAccountsInfo(keys, "processed")), (c: Connection) => said(c.getMultipleAccountsInfoAndContext(keys, { minContextSlot: 5 }))]) expect(await ask(plainReads(make()))).toEqual(await ask(make()));
    expect(asked[1]).toEqual(asked[0]); expect(asked[3]).toEqual(asked[2]);
  });
});

/** an answer of getMultipleAccounts from devnet, 27 Dec: a pool of the exchange, an address where nothing is, an account of another program */
const REAL = {"context":{"slot":537754757,"apiVersion":"4.5.0-rc.1"},"value":[{"data":["RlJMWQMEAQAvIcxq0ENixNw/H3tt1XlQTCF/363eqdw0Ckc1awX15QAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAK7Xf9UFr0bYVwI55Zlzn7pzQkcvMELN7Khx0YxkDO6chrhkzePuA8gnSTl35JwNfadjrqckMzAv2S8LOwQgdWMPo+C30aNKFThdz5uvNqGzqIMVPob745uW7eBWHmqYeV8GmeEMuN83I7BUH7bdiFp07otKID7FQZissXYk9YgSWAAAAAAAAAMgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAdfJiyuadDucE02p6gpPMUF2Zjdgm2bYr4ciUM3JlotEwAAAAAAAAD/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAnAAAAAAAAGQAAAAAAAABUBQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==","base64"],"executable":false,"lamports":1236000,"owner":"4jFuWmjNRanhsMtB1bPUDXR6xJ51WfRpTd2EoV8su76f","rentEpoch":18446744073709552000,"space":352},null,{"data":["TUtUUAAAAAATAAAAAAAAAD57Lgjxi4+zbZ5SocHBoVoVxFqxwaHBhC2IRFknbNTNsxf05SZsPXStLtqsOTS87QQy43XTYhW6/wdSmd4H4SjYn2kjIWNKVQ7TdhUkZMCEDvBfTJC/f1YE+qNXCgDo9gAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA89WtSnZSF6AwjaZA4pz6x9R5vGsCa10AN2Kd99x+mGcCs+QapBBn52l8ocziDjoIodR2XZwRva3JhgNkvTF+n9AHAAAAAAAA6AMAAAAAAAAyAAAAAAAAAAoAAAAAAAAAWgAAAAAAAADXLs3fAQAAAOgDAAAAAAAAlBEAAAAAAAAAAAAABQAAAJoyGwAAAAAAFXoNIAAAAAAAAAAAAAAAQKCfaCYEAABAYGCX2fv//z8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAhNcXAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==","base64"],"executable":false,"lamports":1421400,"owner":"4Az46WvF3DG3pDQjrGQtZcrxMPyrhdUd4BcJGjmwSjKa","rentEpoch":18446744073709552000,"space":424}]};
it("a real answer with one account missing and one of another owner: each in its place, the missing one null, each with its own owner", async () => {
  const { make } = answers({ result: REAL }), keys = ["FJkoYMbPNYbZixoduVWQU9MALZdY6rQx8CrBP1cUkkP6", key(), "Vn1FHns7Fw7fJMhQh3LEzecPphJJPU2cNm2mc29Ghdn"].map((k) => new PublicKey(k));
  const got = await plainReads(make()).getMultipleAccountsInfo(keys, "confirmed"), lib = await make().getMultipleAccountsInfo(keys, "confirmed");
  expect(got).toHaveLength(3); expect(got[1]).toBeNull(); expect(lib[1]).toBeNull();
  for (const i of [0, 2]) {
    expect(got[i]!.owner.toBase58()).toBe(REAL.value[i]!.owner); expect(got[i]!.owner.equals(lib[i]!.owner)).toBe(true); expect(got[i]!.lamports).toBe(lib[i]!.lamports);
    expect(got[i]!.data.equals(lib[i]!.data)).toBe(true); expect(got[i]!.data.toString("base64")).toBe(REAL.value[i]!.data[0]);
  }
  expect(got[0]!.owner.equals(got[2]!.owner)).toBe(false);
});

it("rows are real keys and bytes, and the library's checker does not see them (one key for one owner)", async () => {
  const { make } = answers({ result: rows }), got = await plainReads(make()).getProgramAccounts(program);
  expect(got).toHaveLength(3); expect(got[0].pubkey).toBeInstanceOf(PublicKey); expect(Buffer.isBuffer(got[0].account.data)).toBe(true); expect(got[2].account.data[39]).toBe(3);
  expect(got[0].account.owner).toBe(got[1].account.owner);
});
it("two reads at the same time, answered in the other order, also through the page's shared reads: each has its own rows", async () => {
  const wait: (() => void)[] = [], conn = dedupeConnection(plainReads(new Connection("http://node.test", { disableRetryOnRateLimit: true, fetch: (async (_u: string, i: { body: string }) => {
    const q = JSON.parse(i.body), one = q.params[0][0] as string; await new Promise<void>((r) => { wait.push(r); }); return new Response(JSON.stringify({ jsonrpc: "2.0", id: q.id, ...ctx([acc(one === keys[0].toBase58() ? 1 : 2)]) }));
  }) as never }))), keys = [new PublicKey(key()), new PublicKey(key())];
  const both = keys.map((k) => conn.getMultipleAccountsInfo([k])); await expect.poll(() => wait.length).toBe(2); wait[1]!(); expect((await both[1])[0]!.data[0]).toBe(2); wait[0]!(); expect((await both[0])[0]!.data[0]).toBe(1);
});
it("only these two reads are ours: nothing else on the connection changes, sends least of all", () => {
  const c = plainReads(answers({}).make()), before = Object.keys(answers({}).make());
  expect(Object.keys(c).filter((k) => !before.includes(k)).sort()).toEqual(["getMultipleAccountsInfoAndContext", "getProgramAccounts"]); expect(c.sendRawTransaction).toBe(Connection.prototype.sendRawTransaction);
});
