"use client";

/** the list page as it is, with the markets and their day and volume made up (lib/dev/fake-markets): only the two reads of those figures are answered here */
import { useEffect, useMemo, useState } from "react";
import { SWRConfig, type Middleware } from "swr";
import { MarketsList } from "@/components/lean/app/pages/LeanMarkets";
import { useOrderedMarkets } from "@/components/lean/app/shared";
import { useNamesOnce } from "@/components/lean/app/markets/names";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fakeMarkets, type Fake } from "@/lib/dev/fake-markets";

const made = (f: Fake): Middleware => (next) => (key, fetcher, config) => {
  const mine = key === "/api/lean/day" ? () => Promise.resolve({ markets: f.day }) : key === "/api/lean/index-stats" ? () => Promise.resolve({ volume: f.volume, stats: {}, tokens: {}, lines: {} }) : null;
  return next(key, mine ? (mine as unknown as typeof fetcher) : fetcher, config);
};

function List({ fake }: { fake: Fake }) {
  const read = useOrderedMarkets(true);
  // names kept as the page keeps them: the measurement is of the list, not of looking a name up
  const nameOf = useNamesOnce((it: MarketItem) => fake.names.get(it.address.toBase58())!, fake.items);
  const m = useMemo(() => ({ ...read, items: fake.items, ordered: [...fake.items].sort((a, b) => fake.volume[b.address.toBase58()]! - fake.volume[a.address.toBase58()]!), isEarly: false, error: null, addonsError: null, failing: undefined, nameOf }), [read, fake, nameOf]);
  return <MarketsList m={m as typeof read} />;
}

export function FakeList() {
  const [n, setN] = useState<number | null>(null);
  useEffect(() => setN(Math.min(20_000, Number(new URLSearchParams(location.search).get("n") ?? 2_400) || 2_400)), []);
  const fake = useMemo(() => (n === null ? null : fakeMarkets(n)), [n]);
  const config = useMemo(() => (fake ? { provider: () => new Map(), use: [made(fake)] } : null), [fake]);
  return fake && config ? <SWRConfig value={config}><List fake={fake} /></SWRConfig> : null;
}
