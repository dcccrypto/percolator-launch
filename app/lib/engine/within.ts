/** The answer, or an error when it does not come in time: a node can take a request and never answer it, and no press may wait for that. The request itself runs on; only for reads */
export const within = <T,>(p: Promise<T>, ms: number): Promise<T> => new Promise<T>((ok, no) => {
  const t = setTimeout(() => no(new Error("The network did not answer in time.")), ms);
  p.then((v) => { clearTimeout(t); ok(v); }, (e: unknown) => { clearTimeout(t); no(e); });
});
