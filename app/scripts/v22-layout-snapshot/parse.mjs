/**
 * v22dev item 13: a small, dependency-free reader for the WRAPPER's Rust layout (src/v16_program.rs), so the app's
 * hand-pinned offsets can be checked against the program source without an SBF build.
 *
 * What it does (and only this):
 *   - `pub const NAME: usize = EXPR;` where EXPR is integers, + - * /, parentheses, other parsed consts, and
 *     `size_of::<T>()` / `core::mem::size_of::<T>()` of a struct this file can lay out.
 *   - `#[repr(C)] pub struct NAME { field: TYPE, ... }` whose fields are u8/i8/u16/i16/u32/i32/u64/i64/u128/i128/bool
 *     or fixed arrays of those (nested arrays allowed, lengths may be consts). Offsets follow repr(C): each field at
 *     its alignment, size rounded up to the struct alignment. u128 aligns to 16 (what the wrapper relies on; see the
 *     AssetOracleProfileV16 padding notes). Anything else (a nested struct, a generic, Pubkey) leaves the struct
 *     UNRESOLVED rather than guessed.
 *   - `const _: () = assert!(core::mem::size_of::<T>() == N)` and `assert!(core::mem::offset_of!(T, f) == N)` in the
 *     source are re-checked against the computed layout (`selfChecks`), so a wrong rule shows up as a failure.
 */

const PRIM = {
  u8: [1, 1], i8: [1, 1], bool: [1, 1],
  u16: [2, 2], i16: [2, 2],
  u32: [4, 4], i32: [4, 4],
  u64: [8, 8], i64: [8, 8],
  u128: [16, 16], i128: [16, 16],
};

const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

/** `pub const NAME: usize = EXPR;` (also `const`, any indentation, multi-line EXPR). */
export function rawConsts(src) {
  const out = new Map();
  const re = /(?:pub(?:\([^)]*\))?\s+)?const\s+([A-Z][A-Z0-9_]*)\s*:\s*usize\s*=\s*([^;]+);/g;
  for (const m of stripComments(src).matchAll(re)) if (!out.has(m[1])) out.set(m[1], m[2].replace(/\s+/g, " ").trim());
  return out;
}

/** `#[repr(C)] ... pub struct NAME { fields }` (non-generic only). */
export function rawStructs(src) {
  const out = new Map();
  const s = stripComments(src);
  const re = /#\[repr\(C\)\][\s\S]*?pub\s+struct\s+([A-Za-z0-9_]+)\s*\{([\s\S]*?)\n\s*\}/g;
  for (const m of s.matchAll(re)) {
    const fields = [];
    for (const line of m[2].split(/,\s*\n|\n/)) {
      const f = line.trim().replace(/,$/, "").match(/^(?:pub(?:\([^)]*\))?\s+)?([a-z_][a-z0-9_]*)\s*:\s*(.+)$/);
      if (f) fields.push({ name: f[1], type: f[2].trim() });
    }
    if (!out.has(m[1])) out.set(m[1], fields);
  }
  return out;
}

function makeEvaluator(src) {
  const consts = rawConsts(src);
  const structs = rawStructs(src);
  const constVals = new Map();
  const layouts = new Map();
  const inProgress = new Set();

  function evalConst(name) {
    if (constVals.has(name)) return constVals.get(name);
    const expr = consts.get(name);
    if (expr === undefined || inProgress.has(name)) return null;
    inProgress.add(name);
    const v = evalExpr(expr);
    inProgress.delete(name);
    if (v !== null) constVals.set(name, v);
    return v;
  }

  function evalExpr(expr) {
    let failed = false;
    const replaced = expr
      .replace(/(?:core::mem::|std::mem::)?size_of::<\s*([A-Za-z0-9_]+)\s*>\(\)/g, (_, t) => {
        const l = layoutOf(t);
        if (!l) failed = true;
        return l ? String(l.size) : "0";
      })
      .replace(/\b([A-Z][A-Z0-9_]*)\b/g, (_, n) => {
        const v = evalConst(n);
        if (v === null) failed = true;
        return v === null ? "0" : String(v);
      })
      .replace(/_/g, "")
      .replace(/\bas usize\b/g, "");
    if (failed || !/^[\d\s+\-*/()]+$/.test(replaced)) return null;
    // Integer arithmetic only: evaluate with BigInt-free integer semantics (division floors like Rust usize).
    const tokens = replaced.match(/\d+|[+\-*/()]/g) ?? [];
    let i = 0;
    const peek = () => tokens[i];
    const next = () => tokens[i++];
    function factor() {
      const t = next();
      if (t === "(") { const v = sum(); next(); return v; }
      return Number(t);
    }
    function term() {
      let v = factor();
      while (peek() === "*" || peek() === "/") { const op = next(); const r = factor(); v = op === "*" ? v * r : Math.floor(v / r); }
      return v;
    }
    function sum() {
      let v = term();
      while (peek() === "+" || peek() === "-") { const op = next(); const r = term(); v = op === "+" ? v + r : v - r; }
      return v;
    }
    const v = sum();
    return Number.isSafeInteger(v) && i === tokens.length ? v : null;
  }

  /** [size, align] of a field type, or null. */
  function typeInfo(t) {
    t = t.trim();
    if (PRIM[t]) return PRIM[t];
    const arr = t.match(/^\[(.+);\s*([^\]]+)\]$/);
    if (arr) {
      // split "[[u8; 32]; N]" correctly: the element type is everything before the LAST top-level ';'.
      let depth = 0, cut = -1;
      const inner = t.slice(1, -1);
      for (let k = 0; k < inner.length; k++) {
        if (inner[k] === "[") depth++;
        else if (inner[k] === "]") depth--;
        else if (inner[k] === ";" && depth === 0) cut = k;
      }
      if (cut < 0) return null;
      const el = typeInfo(inner.slice(0, cut));
      const n = evalExpr(inner.slice(cut + 1).trim());
      return el && n !== null ? [el[0] * n, el[1]] : null;
    }
    const l = layoutOf(t);
    return l ? [l.size, l.align] : null;
  }

  function layoutOf(name) {
    if (layouts.has(name)) return layouts.get(name);
    const fields = structs.get(name);
    if (!fields || inProgress.has(`struct:${name}`)) return null;
    inProgress.add(`struct:${name}`);
    let off = 0, align = 1;
    const offsets = {};
    for (const f of fields) {
      const info = typeInfo(f.type);
      if (!info) { inProgress.delete(`struct:${name}`); return null; }
      const [size, a] = info;
      off = Math.ceil(off / a) * a;
      offsets[f.name] = off;
      off += size;
      align = Math.max(align, a);
    }
    inProgress.delete(`struct:${name}`);
    const l = { size: Math.ceil(off / align) * align, align, offsets };
    layouts.set(name, l);
    return l;
  }

  return { consts, structs, evalConst, layoutOf };
}

/**
 * The snapshot: the requested consts and struct field offsets, plus the source's own size_of / offset_of asserts
 * re-checked against the computed layouts.
 */
export function snapshotFromSource(src, want) {
  const ev = makeEvaluator(src);
  const consts = {};
  const unresolved = [];
  // `assert!(NAME == 10607)`-style pins in the source: used for a const whose expression needs engine types.
  const asserted = {};
  for (const m of stripComments(src).matchAll(/assert!\(\s*([A-Z][A-Z0-9_]*)\s*==\s*([0-9_]+)\s*\)/g)) asserted[m[1]] = Number(m[2].replace(/_/g, ""));
  const constSource = {};
  for (const c of want.consts) {
    const v = ev.evalConst(c);
    if (v !== null) { consts[c] = v; constSource[c] = "computed"; }
    else if (asserted[c] !== undefined) { consts[c] = asserted[c]; constSource[c] = "asserted"; }
    else unresolved.push(c);
  }
  const fields = {};
  for (const key of want.fields) {
    const [s, f] = key.split(".");
    const l = ev.layoutOf(s);
    const v = l?.offsets[f];
    if (v === undefined) unresolved.push(key); else fields[key] = v;
  }
  const sizes = {};
  for (const s of want.structs ?? []) {
    const l = ev.layoutOf(s);
    if (!l) unresolved.push(`size_of::<${s}>`); else sizes[s] = l.size;
  }
  const selfChecks = [];
  const body = stripComments(src);
  for (const m of body.matchAll(/assert!\(\s*(?:core::mem::)?size_of::<\s*([A-Za-z0-9_]+)\s*>\(\)\s*==\s*([A-Z0-9_]+)\s*\)/g)) {
    const l = ev.layoutOf(m[1]);
    const want2 = /^\d/.test(m[2]) ? Number(m[2].replace(/_/g, "")) : ev.evalConst(m[2]);
    if (l && want2 !== null) selfChecks.push({ check: `size_of::<${m[1]}>() == ${m[2]}`, computed: l.size, expected: want2, ok: l.size === want2 });
  }
  for (const m of body.matchAll(/assert!\(\s*(?:core::mem::)?offset_of!\(\s*([A-Za-z0-9_:]+)\s*,\s*([a-z0-9_]+)\s*\)\s*==\s*([0-9_]+)\s*\)/g)) {
    const s = m[1].split("::").pop();
    const l = ev.layoutOf(s);
    const v = l?.offsets[m[2]];
    if (v !== undefined) selfChecks.push({ check: `offset_of!(${s}, ${m[2]}) == ${m[3]}`, computed: v, expected: Number(m[3].replace(/_/g, "")), ok: v === Number(m[3].replace(/_/g, "")) });
  }
  return { consts, constSource, fields, sizes, unresolved, selfChecks };
}

/** What the app pins by hand and the parity test compares (item 13). Extend here when the app pins more. */
export const WANT = {
  consts: ["HEADER_LEN", "WRAPPER_CONFIG_LEN", "MARKET_GROUP_OFF", "ASSET_ORACLE_PROFILE_LEN", "ASSET_ORACLE_WRAPPER_LEN", "PORTFOLIO_ACCOUNT_LEN"],
  fields: ["AssetOracleProfileV16.next_portfolio_id", "AssetOracleProfileV16._padding0"],
  structs: ["AssetOracleProfileV16"],
};
