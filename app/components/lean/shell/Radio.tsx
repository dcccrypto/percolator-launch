"use client";
/** The radio of the old site, as two words in the bottom line: on the start page, and wherever one goes while it plays. Nothing is loaded before the first press. */
import { useEffect, useRef, useState, type FC } from "react";
import { usePathname } from "next/navigation";
import { WordButton } from "../kit/button";

export const Radio: FC = () => {
  const path = usePathname(), [on, setOn] = useState(false), [failed, setFailed] = useState(false), sound = useRef<HTMLAudioElement | null>(null);
  useEffect(() => () => { sound.current?.pause(); }, []);
  if (path !== "/" && !on) return null;
  const press = async () => {
    if (on) { sound.current?.pause(); setOn(false); return; }
    const a = (sound.current ??= Object.assign(new Audio("/audio/percolator.mp3"), { loop: true, volume: 0.5 }));
    // the browser itself can stop it (headphones out, another tab): then the word says so
    a.onpause = () => setOn(false);
    try { await a.play(); setFailed(false); setOn(true); } catch { setFailed(true); }
  };
  return <WordButton data-testid="radio" aria-pressed={on} onClick={press} className={on ? "text-ink" : ""}>{on ? "Stop radio" : failed ? "Radio cannot play" : "Radio"}</WordButton>;
};
