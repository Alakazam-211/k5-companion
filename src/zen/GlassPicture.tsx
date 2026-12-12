import { Component, useId, useMemo, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";
import { avatarBand, avatarLayers, avatarShadowBox, TRUE_CURVE_MIN_PX } from "../shared/shape-calc.mjs";
import { useCurvedPictures } from "../theme/cornerStore";
import "./workspaceAvatar.css";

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

/** The rim, and the light along the top, as box-shadow text. The colours
 *  stay variables (workspaceAvatar.css), so a theme change repaints them. */
const GLASS = { rim: { width: 1, color: "var(--k2-avatar-rim)" }, highlight: "inset 0 1px 0 var(--k2-avatar-sheen)" };
/** Small ones have a softer light (workspaceAvatar.css .k2-avatar-sm). */
const SMALL_PX = 32;
const GLASS_SMALL = { ...GLASS, highlight: "inset 0 1px 0 var(--color-ring-edge)" };
const SHADOW = "0 1px 3px var(--k2-avatar-shadow)";

/** What can be drawn. An SVG paints a colour it can't read black, so a value
 *  that makes no sense gets the plain picture. */
function drawable(size: number, fill: string, src: string | null): boolean {
  const colour = fill.trim() !== "" && !/[;:{}<>"'\\]|url\(/i.test(fill);
  return size <= 1024 && colour && (!src || /^(data:image\/|https?:|blob:)/i.test(src));
}

/** A photo with no see-through parts for certain. The shared drawing stops the
 *  colour under a photo at the rim, so none of it fringes the photo. Any other
 *  kind may be a logo on its colour, and then the rim needs the colour too. */
function solid(src: string | null): boolean {
  return !!src && /^data:image\/jpe?g[;,]/i.test(src);
}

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
  const art = useMemo(
    () =>
      drawable(size, fill, src)
        ? {
            ...avatarLayers({ size, fill, photo: src ?? undefined, ...(glass ? (size <= SMALL_PX ? GLASS_SMALL : GLASS) : null) }),
            // From past the edge, as the rim: the clip alone cuts its outside.
            ring: ring ? { d: avatarBand(size, "squircle", -1, 2), fill: ring } : null,
            shadow: avatarShadowBox("squircle", SHADOW),
          }
        : null,
    [size, fill, src, ring, glass]
  );
  if (!art) return <>{plain(src)}</>;
  return (
    <span {...host} className="k2-picture-curve flex items-center justify-center shrink-0 font-bold" style={{ ...text, width: size, height: size }}>
      <span aria-hidden style={art.shadow} />
      <svg className="k2-picture-art" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden focusable={false} data-testid="glass-picture">
        <clipPath id={id}>
          <path d={art.clip} />
        </clipPath>
        <g clipPath={`url(#${id})`}>
          <path d={solid(src) ? art.body.d : art.clip} style={{ fill: art.body.fill }} />
          {art.photo ? (
            <image key={art.photo} href={art.photo} width={size} height={size} preserveAspectRatio="xMidYMid slice" onError={() => onBroken(art.photo!)} />
          ) : null}
          {art.ring ? <path d={art.ring.d} fillRule="evenodd" style={{ fill: art.ring.fill }} /> : null}
          {art.highlights.map((h, i) => (
            <path key={i} d={h.d} style={{ fill: h.fill }} />
          ))}
          {art.rim ? <path d={art.rim.d} fillRule="evenodd" style={{ fill: art.rim.fill }} /> : null}
        </g>
      </svg>
      {src ? null : <span className="relative flex">{children}</span>}
    </span>
  );
}

/** A picture of any size: under Squircle its true curve, with the glass along
 *  it (the shared shape-calc.mjs). Beside Plain's corners only from
 *  TRUE_CURVE_MIN_PX up, where a plain corner shows its flat sides. Round, an
 *  engine with corner-shape and every failure draw `plain`. */
export function GlassPicture(props: Props) {
  const { size, src, plain } = props;
  const which = useCurvedPictures();
  const curved = which === "all" || (which === "large" && size >= TRUE_CURVE_MIN_PX);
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
