/** Equal questions that are asked while one is on its way get its answer: `run` is called once per key at a time. Nothing is kept after it settles. */
export function joinFlight<T>(flights: Map<string, Promise<T>>, key: string, run: () => Promise<T>): Promise<T> {
  let p = flights.get(key);
  if (!p) {
    p = run().finally(() => flights.delete(key));
    flights.set(key, p);
  }
  return p;
}
