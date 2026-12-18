import { useState } from "react";
import type { ReactElement } from "react";

export interface RollingTextProps {
  readonly value: string;
  readonly className?: string;
}

interface Glyph {
  readonly char: string;
  readonly previous: string | null;
  readonly rolls: number;
}

function RollingGlyph({ char }: { readonly char: string }): ReactElement {
  const [glyph, setGlyph] = useState<Glyph>({ char, previous: null, rolls: 0 });
  if (glyph.char !== char) setGlyph({ char, previous: glyph.char, rolls: glyph.rolls + 1 });
  return (
    <span className="rolling-text__glyph">
      {glyph.previous === null ? null : <span key={`out-${glyph.rolls}`} className="rolling-text__out">{glyph.previous}</span>}
      <span key={`in-${glyph.rolls}`} className="rolling-text__in" data-rolling={glyph.previous === null ? undefined : ""}>{glyph.char}</span>
    </span>
  );
}

export function RollingText({ value, className }: RollingTextProps): ReactElement {
  const chars = [...value];
  return (
    <span className={className ? `rolling-text ${className}` : "rolling-text"}>
      {chars.map((char, index) => <RollingGlyph key={chars.length - index} char={char} />)}
    </span>
  );
}
