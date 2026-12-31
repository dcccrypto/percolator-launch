/** The answer, or an error when it does not come in time: a node can take a request and never answer it, and no press may wait for that. The request itself runs on; only for reads */
export const within = <T,>(p: Promise<T>, ms: number): Promise<T> => new Promise<T>((ok, no) => {
  const t = setTimeout(() => no(new Error("The network did not answer in time.")), ms);
  p.then((v) => { clearTimeout(t); ok(v); }, (e: unknown) => { clearTimeout(t); no(e); });
});

/** how long a read may hold up a press or a page: 5 seconds at the most */
export const ANSWER_MS = 5_000;
/** The answer, or undefined when it does not come in `ms` or fails. For a read that has a fallback. The timer is cleared as soon as the answer is in, and a late failure is taken here, so it is never left unhandled */
export const orUndefined = <T,>(p: Promise<T>, ms: number): Promise<T | undefined> => new Promise<T | undefined>((ok) => {
  const t = setTimeout(() => ok(undefined), ms);
  p.then((v) => { clearTimeout(t); ok(v); }, () => { clearTimeout(t); ok(undefined); });
});
