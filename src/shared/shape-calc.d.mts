// Types for shape-calc.mjs. MIT licence: the notice is at the top of that file.

export const K: number
export const N: number
export const M: number
export const A: number
export const MATCH: number
export const TRUE_CURVE_MIN_PX: number
export const HOLD_APPLE_NATIVE: boolean
export const APPLE_SIGNS: string
export const PATH_SIZE: number
export const PATH_SPAN: number
export const SEAM: number
export const TUCK: number

export interface ShapeFacts {
  /** px. Leave it out when it isn't known. */
  width?: number | null
  height?: number | null
  /** Its radius is at least half its shorter side. */
  fullyRound?: boolean
  hasText?: boolean
  /** A mark that means something by itself: status, unread, presence. */
  isSignal?: boolean
}
export type ShapeClass = 'circle' | 'true-curve' | 'matched'
export function classifyShape(shape: ShapeFacts): ShapeClass

export function nativeCondition(hold?: boolean): string

export function squirclePath(opts?: { size?: number; span?: number; inset?: number; a?: number; m?: number }): string

export const CURVE_SHAPE_CONDITION: string
export const DEFAULT_STRENGTH: number

export type Point = readonly [number, number]
/** One corner in a unit box: two cubics sharing the fourth point. */
export type Corner = readonly [Point, Point, Point, Point, Point, Point, Point]
/** A number of px, or any CSS length (`var(--r)`). A sum needs its own calc(). */
export type Length = number | string
/** All four corners, or top left, top right, bottom right, bottom left. The
 *  number 0 is a square corner. At most half the shorter side: curveShape
 *  doesn't cap it. */
export type Radius = Length | readonly [Length, Length, Length, Length]

/** What to outline, px, counted inwards from the box's edge. */
export type Layer =
  /** The whole shape. */
  | { kind: 'body'; inset?: number }
  /** Light along the top: the shape at `inset`, less itself moved down by
   *  `offset`. `tuck` runs its upper edge on under the rim above it. */
  | { kind: 'highlight'; inset: number; offset: number; tuck?: number }
  /** An even band along the edge, `width` wide (a focus ring: inset below 0). */
  | { kind: 'rim'; width: number; inset?: number }

export interface CurveShape {
  radius: Radius
  layer: Layer
  strength?: number
  /** How far, px, the cut element's own box reaches past the box whose corners
   *  these are, on every side. */
  grow?: number
}

export function curveShape(options: CurveShape): string
export function corner(strength?: number): Corner
export function diagonal(strength?: number): number
export function offCurve(point: Point, strength?: number): number
export function cubicPoint(corner: Corner, t: number): Point
export function worstError(corner: Corner, strength?: number): number
export function matchedRatio(strength?: number): number
export function underlayRatio(strength?: number): number

export type AvatarShape = 'squircle' | 'round'

export interface AvatarOptions {
  /** px, 48 and up. */
  size: number
  shape?: AvatarShape
  /** A CSS colour, also painted under a photo. */
  fill: string
  /** A data: or http(s) URL, cropped to fill. */
  photo?: string
  rim?: { width: number; color: string }
  /** Box-shadow text: its inset layers' vertical offset and colour are drawn. */
  highlight?: string
  /** A ring outside the picture: 2px wide, 2px out, unless told otherwise. */
  ring?: { color: string; gap?: number; width?: number }
  /** The highlight's overlap with the rim, px. */
  seam?: number
}

export interface AvatarPiece {
  /** Path data for a size x size box. */
  d: string
  /** A CSS colour. */
  fill: string
}

/** Back to front. `rim` and `ring` need fill-rule="evenodd"; `ring` goes
 *  outside the group that `clip` clips. */
export interface AvatarLayers {
  size: number
  clip: string
  body: AvatarPiece
  photo: string | null
  highlights: AvatarPiece[]
  rim: AvatarPiece | null
  ring: AvatarPiece | null
}

export interface AvatarShadowBox {
  position: 'absolute'
  top: string
  right: string
  bottom: string
  left: string
  borderRadius: string
  boxShadow: string
  pointerEvents: 'none'
}

export interface AvatarGlass {
  rim: { width: number; color: string }
  highlight: string
  shadow: string
}

export function avatarPath(size: number, shape?: AvatarShape, inset?: number): string
export function avatarBand(size: number, shape: AvatarShape | undefined, inset: number, width: number): string
export function avatarHighlight(size: number, shape: AvatarShape | undefined, inset: number, dy: number, seam?: number): string
export function avatarShadowBox(shape: AvatarShape | undefined, shadow: string | undefined): AvatarShadowBox
export function avatarLayers(options: AvatarOptions): AvatarLayers
export function avatarSvg(options: AvatarOptions & { id: string }): string
export function readAvatarGlass(
  el: Element,
  names: { rim: string; highlight: string; shadow?: string; rimWidth?: string | number },
): AvatarGlass
