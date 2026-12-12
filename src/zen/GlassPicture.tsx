import { Component, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";
import { squirclePicture } from "../lib/squirclePicture";
import { useCurvedPictures } from "../theme/cornerStore";
import "./workspaceAvatar.css";

/** From this size up, Squircle draws a picture's true curve (a plain corner
 *  shows its flat sides that big); smaller ones keep the plain corner. */
export const GLASS_PICTURE_MIN_PX = 48;

/** Anything that throws inside: the plain picture instead, until the photo
 *  (`of`) changes. */
class Fallback extends Component<{ of: string | null; plain: ReactNode; children: ReactNode }, { failed: boolean; of: string | null }> {
  state = { failed: false, of: this.props.of };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  static getDerivedStateFromProps(props: { of: string | null }, state: { of: string | null }) {
    return props.of === state.of ? null : { failed: false, of: props.of };
  }
  render() {
    return this.state.failed ? this.props.plain : this.props.children;
  }
}

type Glass = { rim: string; highlight: string };
const GLASS: Glass = { rim: "var(--k2-avatar-rim)", highlight: "var(--k2-avatar-sheen)" };

type Props = {
  size: number;
  /** The colour behind the initial or the photo. */
  fill: string;
  src: string | null;
  /** The rim and the light along the top. */
  glass: boolean;
  /** A hairline of its own under the rim (a channel's tile). */
  ring?: string;
  /** Today's picture, a plain box with a corner radius: what Round, a small
   *  size and any failure draw. Given null, its colour and initial. */
  plain: (src: string | null) => ReactNode;
  /** The curved picture's own element: the plain one's attributes (test
   *  ids, aria) and text styles. */
  host: HTMLAttributes<HTMLSpanElement> & { [data: `data-${string}`]: string | undefined };
  text: CSSProperties;
  /** The initial or glyph, when there is no photo. */
  children: ReactNode;
};

function Curved({ size, fill, src, glass, ring, plain, host, text, children, onBroken }: Props & { onBroken: (src: string) => void }) {
  const id = `k2p${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const svg = useMemo(
    () => squirclePicture({ id, size, fill, image: src, ring, ...(glass ? GLASS : null) }),
    [id, size, fill, src, ring, glass]
  );
  // An <image>'s error doesn't bubble; it is seen on the way down. A layout
  // effect: a cached or malformed photo can fail before a later one runs.
  const art = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = art.current;
    if (!el || !src) return;
    const failed = () => onBroken(src);
    el.addEventListener("error", failed, true);
    return () => el.removeEventListener("error", failed, true);
  }, [src, svg, onBroken]);
  if (!svg) return <>{plain(src)}</>;
  return (
    <span {...host} className="k2-picture-curve flex items-center justify-center shrink-0 font-bold" style={{ ...text, width: size, height: size }}>
      <span ref={art} className="k2-picture-art" aria-hidden data-testid="glass-picture" dangerouslySetInnerHTML={{ __html: svg }} />
      {src ? null : <span className="relative flex">{children}</span>}
    </span>
  );
}

/** A picture of any size: under Squircle, from GLASS_PICTURE_MIN_PX up, its
 *  true curve with the glass redrawn along it (squirclePicture.ts). Round,
 *  an engine with corner-shape, smaller pictures and every failure draw
 *  `plain`. */
export function GlassPicture(props: Props) {
  const { size, src, plain } = props;
  const curved = useCurvedPictures() && size >= GLASS_PICTURE_MIN_PX;
  const [broken, setBroken] = useState<string | null>(null);
  if (!curved) return <>{plain(src)}</>;
  // A photo that didn't load: its colour and initial.
  if (src && src === broken) return <>{plain(null)}</>;
  return (
    <Fallback of={src} plain={plain(src)}>
      <Curved {...props} onBroken={setBroken} />
    </Fallback>
  );
}
