// When a settled card was settled, after its line: "Allowed by riley ·
// Yesterday 1:04 PM". The time never breaks inside itself; on a narrow line
// it moves down whole, after the dot.

import type { CSSProperties } from "react";
import { systemWhen } from "./systemWhen";

/** Nothing without a time. `style`: quieter words after a louder line. */
export function CardWhen({ at, style }: { at: number | null | undefined; style?: CSSProperties }) {
  const when = systemWhen(at);
  if (!when) return null;
  return (
    <span style={style} data-testid="card-when">
      {"\u00a0· "}
      {/* A box of its own: WebKit didn't break before a nowrap span that
          ran over by a few pixels, and the bubble cut it. */}
      <span className="inline-block whitespace-nowrap">{when}</span>
    </span>
  );
}

/** A card's line, then its time (which takes the place of a full stop). */
export function LineWithWhen({ words, at }: { words: string; at: number | null | undefined }) {
  const timed = systemWhen(at) !== "";
  return (
    <>
      {timed ? words.replace(/([^.])\.$/, "$1") : words}
      <CardWhen at={at} />
    </>
  );
}
