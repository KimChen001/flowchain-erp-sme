import { useEffect, useRef, useState } from "react";

// What the server says an action will do, read by itself while its dialog is
// filled in, so there is no button to press first. `question` is all the answer
// depends on, the record's version included: null while something is still
// missing. `ask` sends it. The last answer stays, marked not `current`, until
// the next one is there.
export function useLivePreview<T>(question: unknown, ask: () => Promise<T>, pause = 300) {
  const asked = question ? JSON.stringify(question) : "";
  const [answer, setAnswer] = useState<{ asked: string; value: T } | null>(null);
  const [problem, setProblem] = useState<unknown>(null);
  const [round, setRound] = useState(0);
  const latest = useRef(asked);
  latest.current = asked;
  const reading = useRef<{ asked: string; value: Promise<T> } | null>(null);
  const current = Boolean(asked) && answer?.asked === asked;

  // The answer to what the dialog holds now: the one on the screen, the one on
  // its way, or a new one. Throws when it cannot be read.
  async function read(): Promise<T | null> {
    if (!asked) return null;
    if (answer && answer.asked === asked) return answer.value;
    if (reading.current?.asked !== asked) {
      reading.current = { asked, value: ask() };
    }
    const mine = reading.current!;
    try {
      const value = await mine.value;
      if (latest.current === asked) {
        setAnswer({ asked, value });
        setProblem(null);
      }
      return value;
    } catch (cause) {
      if (latest.current === asked) setProblem(cause);
      throw cause;
    } finally {
      if (reading.current === mine) reading.current = null;
    }
  }

  useEffect(() => {
    setProblem(null);
    if (!asked) {
      setAnswer(null);
      return;
    }
    if (current) return;
    // At once as the dialog opens, after a short pause while someone types.
    const timer = setTimeout(() => void read().catch(() => undefined), answer ? pause : 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, round]);

  return {
    preview: asked ? answer?.value ?? null : null,
    current,
    problem,
    read,
    // The record changed elsewhere: what was said no longer holds.
    forget: () => {
      setAnswer(null);
      setRound((value) => value + 1);
    },
  };
}
