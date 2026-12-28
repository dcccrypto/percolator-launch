/**
 * Part of the page's <head> script (lib/engine/snapshot.ts `bootScript`): on a trade page the first page of candles is asked for before any of our code is there. The address names the market,
 * so our own bars are asked for at once and the token's pool or the index as soon as the small head file has said where they come from. early.ts takes the answers over.
 * The addresses are the ones provider.ts makes, letter for letter (head-bars.test.ts holds the two together); another one would only be a request too many.
 */
import { indexerUrl } from "@/lib/engine/indexer-url";
import { RESOLUTION_SECONDS } from "../data/provider";
import { QUERY } from "./provider";

const js = (v: unknown): string => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
const SIZES = Object.fromEntries(Object.entries(QUERY).map(([res, q]) => [res, [...q.split(":"), RESOLUTION_SECONDS[res as keyof typeof QUERY]]]));

/** plain ES5, runs inside the boot script's own try: `b` = window.__LEAN_BOOT__, `t` = the match of /trade/<market> */
export function headBars(indexer: string | null = indexerUrl()): string {
  return `if(t){b.bars={};var Z=${js(SIZES)},z="15";try{z=localStorage.getItem("perc:tv:interval")||z}catch(e){}z=Object.prototype.hasOwnProperty.call(Z,z)?Z[z]:Z["15"];`
    + `var A=function(u){if(b.bars[u])return;var x=b.bars[u]={at:Date.now(),p:fetch(u)};x.p.then(function(){x.at=Date.now()},function(){delete b.bars[u]})};`
    + (indexer ? `var O=function(k){A(${js(`${indexer}/lean/candles?market=`)}+encodeURIComponent(k)+"&secs="+z[2])};if(t[1])O(t[1]);` : "var O=function(){};")
    + `b.head&&b.head.then(function(j){var h=j&&j.head;if(!h||(t[1]&&h.k!==t[1]))return;if(!t[1])O(h.k);if(typeof h.b==="string"&&/^\\/api\\//.test(h.b))A(h.b+"?timeframe="+z[0]+"&aggregate="+z[1]+(/^\\/api\\/chart\\//.test(h.b)?"&limit=1000":""))}).catch(function(){})}`;
}
