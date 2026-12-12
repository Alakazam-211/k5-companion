// The shape calculator against its golden numbers (shape-calc.golden.json).
//
// shape-calc.mjs, its types, its golden numbers and this test are one bundle:
// copy all four together and run this test unedited. Curve points compare
// within 0.0001; markup, paths and conditions compare as exact text. The
// golden markup is the approved drawing's own output, so a difference here is
// a change in what people see, never a number to refresh.

import { describe, expect, it, vi } from 'vitest'
import golden from './shape-calc.golden.json'
import * as calc from './shape-calc.mjs'
import type { AvatarOptions, AvatarShape, CurveShape, Layer, ShapeFacts } from './shape-calc.mjs'

const TOLERANCE = 0.0001
const SHADOW = '0 1px 3px rgba(0, 0, 0, 0.18)'
const LIGHT = 'inset 0 1px 0 rgba(255, 255, 255, 0.85)'
const base = { id: 'a1', size: 74, fill: '#ff9f0a', rim: { width: 1, color: 'var(--edge)' }, highlight: LIGHT }

type Pt = [number, number]
const RADII = [16, 24, 42] as const
const goldenPoints = (r: 1 | 16 | 24 | 42): Pt[] => golden.curve[r] as Pt[]

/** Points along a path of M, C, L and Z commands, `per` to a curve. */
function points(d: string, per = 400): Pt[] {
  const t = d.match(/[A-Z]|-?[\d.]+/g) ?? []
  const out: Pt[] = []
  let x = 0
  let y = 0
  let i = 0
  const n = (): number => parseFloat(t[i++])
  while (i < t.length) {
    const c = t[i++]
    if (c === 'M' || c === 'L') {
      x = n()
      y = n()
      out.push([x, y])
    } else if (c === 'C') {
      const p = [x, y, n(), n(), n(), n(), n(), n()]
      for (let k = 1; k <= per; k++) {
        const u = k / per
        const v = 1 - u
        const b = [v * v * v, 3 * v * v * u, 3 * v * u * u, u * u * u]
        const at = (j: number): number => b[0] * p[j] + b[1] * p[2 + j] + b[2] * p[4 + j] + b[3] * p[6 + j]
        out.push([at(0), at(1)])
      }
      x = p[6]
      y = p[7]
    } else expect(c).toBe('Z')
  }
  return out
}

/** The distance from a point to a line of joined points. */
function distance([px, py]: Pt, line: Pt[]): number {
  let best = Infinity
  for (let k = 1; k < line.length; k++) {
    const [ax, ay] = line[k - 1]
    const dx = line[k][0] - ax
    const dy = line[k][1] - ay
    const len2 = dx * dx + dy * dy
    const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0
    best = Math.min(best, Math.hypot(px - ax - t * dx, py - ay - t * dy))
  }
  return best
}

describe('constants', () => {
  it.each(Object.entries(golden.constants))('guard: %s', (name, value) => {
    const got = (calc as unknown as Record<string, number>)[name]
    // N and M are worked out; the rest are written down, so they match exactly.
    if (name === 'N' || name === 'M') expect(Math.abs(got - value)).toBeLessThan(1e-9)
    else expect(got).toBe(value)
  })
})

describe('the curve', () => {
  it('guard: the golden points are the true curve, from the constants', () => {
    for (const r of [1, ...RADII] as const) {
      expect(goldenPoints(r)).toHaveLength(9)
      goldenPoints(r).forEach(([gx, gy], i) => {
        const t = (i * Math.PI) / 16
        const x = r * (1 - Math.pow(Math.max(0, Math.cos(t)), 2 / calc.N))
        const y = r * (1 - Math.pow(Math.max(0, Math.sin(t)), 2 / calc.N))
        expect([r, i, Math.abs(x - gx) <= TOLERANCE, Math.abs(y - gy) <= TOLERANCE]).toEqual([r, i, true, true])
      })
    }
  })

  it('guard: both outlines pass within 0.01px of every golden point', () => {
    for (const r of RADII) {
      const corner = points(calc.squirclePath({ size: 2 * r, span: r }), 2000)
      const picture = points(calc.avatarPath(2 * r), 2000)
      for (const p of goldenPoints(r)) {
        expect([r, p, distance(p, corner) <= 0.01, distance(p, picture) <= 0.01]).toEqual([r, p, true, true])
      }
    }
  })

  it.each(golden.path)('guard: the outline, $options', ({ options, d }) => {
    expect(calc.squirclePath(options)).toBe(d)
  })

  it('guard: the outline is a 100 unit box with 48 unit corners unless asked', () => {
    expect(calc.squirclePath()).toBe(calc.squirclePath({ size: 100, span: 48, inset: 0 }))
  })
})

describe('the rule', () => {
  it.each(golden.rule)('guard: $name is $result', ({ shape, result }) => {
    expect(calc.classifyShape(shape as ShapeFacts)).toBe(result)
  })
})

describe('the native condition', () => {
  it('guard: with and without the hold, word for word', () => {
    expect(calc.nativeCondition(true)).toBe(golden.nativeCondition.held)
    expect(calc.nativeCondition(false)).toBe(golden.nativeCondition.lifted)
  })

  it('guard: unasked, it follows HOLD_APPLE_NATIVE', () => {
    expect(calc.nativeCondition()).toBe(calc.nativeCondition(calc.HOLD_APPLE_NATIVE))
  })
})

/** Split at the separators outside brackets. */
function topLevel(text: string, sep: string): string[] {
  const out = ['']
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') depth++
    if (text[i] === ')') depth--
    if (!depth && text.startsWith(sep, i)) {
      out.push('')
      i += sep.length - 1
    } else out[out.length - 1] += text[i]
  }
  return out
}

/** One length from a shape() string, in px, on a side `size` long: px, 100%
 *  and var(--r), with + - * and calc(), min() and max(). */
function px(text: string, size: number, r: number): number {
  const plus = topLevel(text, ' + ')
  if (plus.length > 1) return plus.reduce((sum, t) => sum + px(t, size, r), 0)
  const minus = topLevel(text, ' - ')
  if (minus.length > 1) return minus.slice(1).reduce((sum, t) => sum - px(t, size, r), px(minus[0], size, r))
  const times = topLevel(text, ' * ')
  if (times.length > 1) return times.reduce((product, t) => product * px(t, size, r), 1)
  if (text === 'var(--r)') return r
  if (text === '100%') return size
  const call = /^(calc|min|max)\((.*)\)$/.exec(text)
  if (call) {
    const args = topLevel(call[2], ', ').map((t) => px(t, size, r))
    return call[1] === 'min' ? Math.min(...args) : Math.max(...args)
  }
  if (!/^-?[\d.]+(px)?$/.test(text)) throw new Error(`not a length this test reads: ${text}`)
  return parseFloat(text)
}

/** A shape() string as outlines of points, its curves sampled, for a W x H box. */
function outlines(css: string, W: number, H: number, r: number, steps = 64): Pt[][] {
  const body = /^shape\((?:evenodd )?(.*)\)$/.exec(css)?.[1] ?? ''
  const out: Pt[][] = []
  let at: Pt = [0, 0]
  for (const command of topLevel(body, ', ')) {
    if (command === 'close') continue
    const w = topLevel(command, ' ')
    const p = (i: number): Pt => [px(w[i], W, r), px(w[i + 1], H, r)]
    if (w[0] === 'curve') {
      expect([w.length, w[1], w[4], w[7]]).toEqual([10, 'to', 'with', '/'])
      const [end, a, b] = [p(2), p(5), p(8)]
      const from = at
      for (let i = 1; i <= steps; i++) {
        const t = i / steps
        const u = 1 - t
        const f = (j: 0 | 1): number => u * u * u * from[j] + 3 * u * u * t * a[j] + 3 * u * t * t * b[j] + t * t * t * end[j]
        out[out.length - 1].push([f(0), f(1)])
      }
      at = end
    } else if (w[0] === 'hline' || w[0] === 'vline') {
      expect([w.length, w[1]]).toEqual([3, 'to'])
      at = w[0] === 'hline' ? [px(w[2], W, r), at[1]] : [at[0], px(w[2], H, r)]
      out[out.length - 1].push(at)
    } else {
      const line = w[0] === 'line'
      expect(w.slice(0, -2).join(' ')).toMatch(/^(from|move to|line to)$/)
      at = p(w.length - 2)
      if (line) out[out.length - 1].push(at)
      else out.push([at])
    }
  }
  return out
}

/** Whether an evenodd shape keeps a point: inside an odd number of outlines. */
function keeps(lines: Pt[][], [x, y]: Pt): boolean {
  let inside = false
  for (const line of lines) {
    for (let i = 0, j = line.length - 1; i < line.length; j = i++) {
      const [ax, ay] = line[i]
      const [bx, by] = line[j]
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside
    }
  }
  return inside
}

/** The different points of an outline, to 0.001px, in the order met. */
const distinct = (line: Pt[]): string[] => [...new Set(line.map(([x, y]) => `${Math.round(x * 1000) / 1000} ${Math.round(y * 1000) / 1000}`))]

/** The largest distance, px, of an outline from the true shape: the box inset
 *  by `inset`, its corners superellipses of radius r - inset. */
function worstOff(line: Pt[], W: number, H: number, r: number, inset: number, k: number): number {
  const q = r - inset
  let worst = 0
  for (const [x, y] of line) {
    const u = Math.min(x, W - x) - inset
    const v = Math.min(y, H - y) - inset
    worst = Math.max(worst, u < q && v < q ? Math.abs(calc.offCurve([u / q, v / q], k)) * q : Math.abs(Math.min(u, v)))
  }
  return worst
}

const STRENGTHS = [calc.K, 2]
/** Width, height and radius, px: a radius of half the height included. */
const BOXES = [[38, 30, 15], [369, 40, 20], [369, 142, 20], [300, 90, 24]] as const

describe('the curve at any strength', () => {
  it('guard: at the usual strength it is the written-down curve, and a search for the best handle and the closest round corner finds the same numbers', () => {
    expect(calc.DEFAULT_STRENGTH).toBe(calc.K)
    expect(calc.diagonal()).toBe(calc.M)
    expect(calc.corner()).toEqual([[0, 1], [0, calc.A], [0, 2 * calc.M], [calc.M, calc.M], [2 * calc.M, 0], [calc.A, 0], [1, 0]])
    expect(calc.matchedRatio()).toBe(calc.MATCH)
    // A hair off it, nothing is written down, so both are searched for.
    const near = calc.K + 1e-9
    expect(calc.corner(near)[1][1]).toBe(calc.A)
    expect(calc.matchedRatio(near)).toBe(calc.MATCH)
  })

  it.each(golden.strength)('guard: strength $strength', ({ strength, handle, matched, underlay, host }) => {
    expect(calc.corner(strength)[1][1]).toBe(handle)
    expect(calc.matchedRatio(strength)).toBe(matched)
    expect(calc.underlayRatio(strength)).toBe(underlay)
    expect(calc.hostRatio(strength)).toBe(host)
  })

  it('guard: at strength 1 it is a circle', () => {
    expect(calc.diagonal(1)).toBeCloseTo(1 - Math.SQRT1_2, 9)
    expect(calc.matchedRatio(1)).toBeCloseTo(1, 2)
  })

  it('guard: the handle is the best one: a little more or less is worse', () => {
    for (const k of STRENGTHS) {
      const c = calc.corner(k)
      const best = calc.worstError(c, k)
      expect([k, best < (k === 2 ? 0.00085 : 0.00021)]).toEqual([k, true])
      for (const d of [-0.004, 0.004]) {
        const a = c[1][1] + d
        expect(calc.worstError([c[0], [0, a], c[2], c[3], c[4], [a, 0], c[6]], k)).toBeGreaterThan(best)
      }
    }
  })

  it('guard: offCurve reads the true curve as 0, outside it above 0 and inside below', () => {
    // The golden points were not made by this file, so they check the ruler.
    for (const p of goldenPoints(1)) expect(Math.abs(calc.offCurve(p))).toBeLessThan(1e-8)
    for (const t of [0.2, 0.7, 1.1]) {
      const p: Pt = [1 - Math.pow(Math.cos(t), 1 / 2), 1 - Math.pow(Math.sin(t), 1 / 2)]
      expect(Math.abs(calc.offCurve(p, 2))).toBeLessThan(1e-9)
    }
    expect(calc.offCurve([0.01, 0.01])).toBeGreaterThan(0)
    expect(calc.offCurve([0.5, 0.5])).toBeLessThan(0)
  })
})

describe('the outline as CSS shape()', () => {
  it.each(golden.curveShape)('guard: $name', ({ options, css }) => {
    expect(calc.curveShape(options as CurveShape)).toBe(css)
  })

  it('guard: the condition for an engine that reads it, word for word', () => {
    expect(calc.CURVE_SHAPE_CONDITION).toBe(golden.curveShapeCondition)
  })

  it('guard: the condition tries every form the outlines use, so an engine that lacks one never gets a clip it would drop', () => {
    // Every word, unit and sign, and how deep the math goes.
    const forms = (css: string): Set<string> => new Set(css.replace(/var\(--[\w-]+\)/g, '1px').match(/[a-z]+(?=\()|[a-z]+ to\b|[a-z]+|%| [+*/-] /g))
    const depth = (css: string): number => {
      let d = 0
      return Math.max(...Array.from(css, (ch) => (d += ch === '(' ? 1 : ch === ')' ? -1 : 0)))
    }
    const tried = calc.CURVE_SHAPE_CONDITION
    expect(tried).not.toContain('var(')
    // As written in golden strings, and with a radius capped to half of each axis, as a stylesheet gives it.
    const capped = (['body', 'rim', 'trim', 'patch', 'highlight'] as const).map((kind) =>
      calc.curveShape({ radius: 'min(4px, 50%)', layer: kind === 'highlight' ? { kind, inset: 1, offset: 1 } : kind === 'body' || kind === 'trim' ? { kind } : { kind, width: 1 } })
    )
    for (const css of [...golden.curveShape.map((c) => c.css), ...capped]) {
      expect([css.slice(0, 60), [...forms(css)].filter((f) => !forms(tried).has(f))]).toEqual([css.slice(0, 60), []])
      // Less one: the condition's own brackets.
      expect([css.slice(0, 60), depth(css) <= depth(tried) - 1]).toEqual([css.slice(0, 60), true])
    }
  })

  it('guard: body and rim follow the true curve within 0.02px, at radii 15, 20 and 24 and both strengths', () => {
    for (const k of STRENGTHS) {
      for (const [W, H, r] of BOXES) {
        const [body] = outlines(calc.curveShape({ radius: 'var(--r)', layer: { kind: 'body' }, strength: k }), W, H, r)
        expect([k, r, worstOff(body, W, H, r, 0, k) < (k === 2 ? 0.02 : 0.005)]).toEqual([k, r, true])
        const rim = outlines(calc.curveShape({ radius: 'var(--r)', layer: { kind: 'rim', width: 1 }, strength: k }), W, H, r)
        expect(rim).toHaveLength(2)
        expect([k, r, worstOff(rim[0], W, H, r, 0, k) < 0.02, worstOff(rim[1], W, H, r, 1, k) < 0.02]).toEqual([k, r, true, true])
      }
    }
  })

  it('guard: a px radius and a custom property draw the same', () => {
    const layers: Layer[] = [{ kind: 'body' }, { kind: 'rim', width: 1 }, { kind: 'highlight', inset: 1, offset: 1 }]
    for (const layer of layers) {
      const a = outlines(calc.curveShape({ radius: 20, layer }), 200, 60, 20).flat()
      const b = outlines(calc.curveShape({ radius: 'var(--r)', layer }), 200, 60, 20).flat()
      expect(a).toHaveLength(b.length)
      const apart = Math.max(...a.map((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1])))
      expect([layer.kind, apart < 0.005]).toEqual([layer.kind, true])
    }
  })

  it('guard: a ring outside the box: `grow` is how far the element reaches past it', () => {
    const [outer, inner] = outlines(calc.curveShape({ radius: 'var(--r)', layer: { kind: 'rim', width: 2, inset: -2 }, grow: 2 }), 104, 44, 20)
    // In the element's own box: 100 x 40 at (2, 2), and the ring's outside at 0.
    expect(worstOff(outer, 104, 44, 22, 0, calc.K)).toBeLessThan(0.005)
    expect(worstOff(inner.map(([x, y]): Pt => [x - 2, y - 2]), 100, 40, 20, 0, calc.K)).toBeLessThan(0.005)
  })

  it('guard: the highlight is one closed crescent along the top, as deep as its offset', () => {
    const all = outlines(calc.curveShape({ radius: 20, layer: { kind: 'highlight', inset: 1, offset: 1 } }), 200, 60, 20)
    expect(all).toHaveLength(1)
    for (const [x, y] of all[0]) if (x > 90 && x < 110) expect([1, 2]).toContain(y)
    expect(Math.max(...all[0].map(([, y]) => y))).toBe(21)
    // The tuck lifts only its upper edge.
    const tucked = outlines(calc.curveShape({ radius: 20, layer: { kind: 'highlight', inset: 1, offset: 1, tuck: 0.5 } }), 200, 60, 20)[0].map(([, y]) => y)
    expect([Math.min(...tucked), Math.max(...tucked)]).toEqual([0.5, 21])
  })

  it('guard: at radius 0, as a number or a variable, every layer has square corners', () => {
    const at0 = (layer: Layer, grow: number, W: number, H: number): string[][][] =>
      [0, 'var(--r)'].map((radius) => outlines(calc.curveShape({ radius, layer, grow }), W, H, 0).map(distinct))
    const box = (l: number, t: number, r: number, b: number): string[] => [`${l} ${t}`, `${r} ${t}`, `${r} ${b}`, `${l} ${b}`]
    // The rim: an even band, 1px inside a 100 x 40 box.
    for (const got of at0({ kind: 'rim', width: 1 }, 0, 100, 40)) expect(got).toEqual([box(0, 0, 100, 40), box(1, 1, 99, 39)])
    // The highlight: a straight line along the top, from under the rim (0.5) to 2px.
    for (const got of at0({ kind: 'highlight', inset: 1, offset: 1, tuck: 0.5 }, 0, 100, 40)) expect(got).toEqual([['0.5 0.5', '99.5 0.5', '99 2', '1 2']])
    // A focus ring outside the box is square too, as an outline is there.
    for (const got of at0({ kind: 'rim', width: 2, inset: -2 }, 2, 104, 44)) expect(got).toEqual([box(0, 0, 104, 44), box(2, 2, 102, 42)])
  })

  it('guard: a radius under the inset gives a square inset corner, never one turned inside out', () => {
    for (const radius of [0.25, 1, 1.9]) {
      for (const given of [radius, 'var(--r)']) {
        const [outer, inner] = outlines(calc.curveShape({ radius: given, layer: { kind: 'rim', width: 2 } }), 100, 40, radius)
        expect([given, radius, distinct(inner)]).toEqual([given, radius, ['2 2', '98 2', '98 38', '2 38']])
        expect(worstOff(outer, 100, 40, radius, 0, calc.K)).toBeLessThan(0.005)
      }
    }
  })

  it('guard: from the inset up, inset and ring corners are the radius less, or plus, the distance', () => {
    for (const radius of [1.5, 2, 4, 20]) {
      for (const given of [radius, 'var(--r)']) {
        const [, inner] = outlines(calc.curveShape({ radius: given, layer: { kind: 'rim', width: 1 } }), 100, 40, radius)
        const [ring] = outlines(calc.curveShape({ radius: given, layer: { kind: 'rim', width: 2, inset: -2 }, grow: 2 }), 104, 44, radius)
        expect([given, radius, worstOff(inner, 100, 40, radius, 1, calc.K) < 0.005, worstOff(ring, 104, 44, radius + 2, 0, calc.K) < 0.005]).toEqual([given, radius, true, true])
      }
    }
  })

  it('guard: each corner can have its own radius, and the number 0 is square', () => {
    const [line] = outlines(calc.curveShape({ radius: [20, 20, 0, 0], layer: { kind: 'body' } }), 100, 80, 20)
    expect(line).toContainEqual([100, 80])
    expect(line).toContainEqual([0, 80])
    expect(line).not.toContainEqual([0, 0])
  })

  it('guard: the round corner behind the layers stays inside the curve, and under a 1px rim, up to a 24px radius', () => {
    for (const k of STRENGTHS) {
      for (const r of [10, 15, 20, 24]) {
        const R = calc.underlayRatio(k) * r
        for (let i = 1; i < 200; i++) {
          const t = (i / 200) * (Math.PI / 2)
          // The fill starts half a px in.
          const x = Math.max(R * (1 - Math.cos(t)), 0.5)
          const y = Math.max(R * (1 - Math.sin(t)), 0.5)
          expect([k, r, i, calc.offCurve([x / r, y / r], k) * r < 0.001]).toEqual([k, r, i, true])
          expect([k, r, i, calc.offCurve([(x - 1) / (r - 1), (y - 1) / (r - 1)], k) > 0]).toEqual([k, r, i, true])
        }
      }
    }
  })
})

describe('the trim: one clip on the box itself', () => {
  const W = 200
  const H = 60
  /** A point on the top left corner's 45 degree line, `out` px outside the curve. */
  const diagonal = (r: number, out: number): Pt => [calc.M * r - out * Math.SQRT1_2, calc.M * r - out * Math.SQRT1_2]
  const cut = (layer: Layer, radius: CurveShape['radius'], r: number): Pt[][] => outlines(calc.curveShape({ radius, layer }), W, H, r, 256)

  it('guard: the plain corner under it is the largest one that never runs inside the curve', () => {
    for (const k of STRENGTHS) {
      const least = (share: number): number => {
        let off = 1
        for (let i = 1; i < 2000; i++) {
          const t = (i / 2000) * (Math.PI / 2)
          off = Math.min(off, calc.offCurve([share * (1 - Math.cos(t)), share * (1 - Math.sin(t))], k))
        }
        return off
      }
      // To 3 decimals: 0.0005 under it never runs inside, 0.001 over it does.
      expect([k, least(calc.hostRatio(k) - 0.0005) > -1e-6, least(calc.hostRatio(k) + 0.001) < -1e-4]).toEqual([k, true, true])
    }
  })

  it('guard: it cuts the sliver between the curve and the plain corner, and nothing else', () => {
    for (const r of [8, 14, 24, 30]) {
      for (const radius of [r, 'var(--r)']) {
        const lines = cut({ kind: 'trim' }, radius, r)
        expect(lines).toHaveLength(3)
        expect(worstOff(lines[2], W, H, r, 0, calc.K)).toBeLessThan(0.01)
        // It starts at a plain round corner TRIM_MARGIN further out than the box's own.
        expect(worstOff(lines[1], W, H, (calc.hostRatio() - calc.TRIM_MARGIN) * r, 0, 1)).toBeLessThan(0.01)
        // The box's own plain corner, at 45 degrees and nearer its ends, is cut wherever it is past the curve.
        const R = calc.hostRatio() * r
        for (const t of [0.3, 0.5, Math.PI / 4, 1.1]) {
          const p: Pt = [R * (1 - Math.cos(t)), R * (1 - Math.sin(t))]
          const past = calc.offCurve([p[0] / r, p[1] / r]) * r
          if (past > 0.01) expect([r, radius, t, keeps(lines, p)]).toEqual([r, radius, t, false])
        }
        // Kept: the middle, just inside the curve, and everything outside the box (shadows, badges, rings).
        for (const p of [[W / 2, H / 2], diagonal(r, -0.05), [-2, -2], [W / 2, -30], [W + 100, H + 100], [1, H / 2]] as Pt[]) expect([r, radius, p, keeps(lines, p)]).toEqual([r, radius, p, true])
      }
    }
  })

  it('guard: at radius 0 it cuts nothing, and a square corner beside a round one is left alone', () => {
    for (const radius of [0, 'var(--r)']) {
      const lines = cut({ kind: 'trim' }, radius, 0)
      for (const p of [[0.1, 0.1], [W - 0.1, 0.1], [0.1, H - 0.1], [-0.1, -0.1], [W / 2, H / 2]] as Pt[]) expect([radius, p, keeps(lines, p)]).toEqual([radius, p, true])
    }
    const tail = cut({ kind: 'trim' }, [18, 18, 0, 18], 0)
    // The sliver at a round corner, from the trim's start to the curve, is cut.
    const sliver = (18 * (calc.M + (1 - Math.SQRT1_2) * (calc.hostRatio() - calc.TRIM_MARGIN))) / 2
    expect([keeps(tail, [W - 0.1, H - 0.1]), keeps(tail, [sliver, sliver])]).toEqual([true, false])
  })

  it('guard: with a focus ring it keeps the band the ring asks for, on the curve, and clears the gap', () => {
    for (const r of [0, 8, 14, 24]) {
      for (const radius of [r, 'var(--r)']) {
        const lines = cut({ kind: 'trim', ring: { gap: 2, width: 2 } }, radius, r)
        const top = (out: number): Pt => [W / 2, -out]
        for (const [out, kept] of [[-1, true], [0.5, false], [1.5, false], [2.5, true], [3.5, true], [4.5, false], [5.5, false], [6.5, true], [40, true]] as const) {
          expect([r, radius, out, keeps(lines, top(out))]).toEqual([r, radius, out, kept])
        }
        // The band keeps its width round the corner.
        if (r) for (const [out, kept] of [[0.5, false], [1.6, false], [2.4, true], [3.2, true]] as const) {
          const q = (calc.M * (r + out)) - out
          expect([r, radius, out, keeps(lines, [q, q])]).toEqual([r, radius, out, kept])
        }
      }
    }
  })

  it('guard: the edge patch fills from the plain inner edge to the curve, and nothing more', () => {
    for (const r of [8, 14, 24, 30]) {
      for (const width of [1, 1.5]) {
        for (const radius of [r, 'var(--r)']) {
          const [plain, curve] = cut({ kind: 'patch', width }, radius, r)
          // In the box inside the edge: the curve less the edge, and the plain corner less it.
          expect(worstOff(curve, W, H, r - width, 0, calc.K)).toBeLessThan(0.01)
          const q = r - width
          const inner = calc.M * q
          const outer = (1 - Math.SQRT1_2) * (calc.hostRatio() * r - width)
          expect([r, width, outer < inner]).toEqual([r, width, true])
          const mid = (inner + outer) / 2
          expect([r, width, radius, keeps([plain, curve], [mid, mid]), keeps([plain, curve], [inner + 0.1, inner + 0.1]), keeps([plain, curve], [W / 2, 0.5])]).toEqual([r, width, radius, true, false, false])
        }
      }
    }
  })
})

describe('pictures: golden output', () => {
  it.each(golden.picture)('guard: $name', ({ options, layers, svg }) => {
    expect(calc.avatarLayers(options as AvatarOptions)).toEqual(layers)
    expect(calc.avatarSvg(options as AvatarOptions & { id: string })).toBe(svg)
  })

  it.each(golden.shadowBox)('guard: the shadow box, $shape', ({ shape, shadow, style }) => {
    expect(calc.avatarShadowBox(shape as AvatarShape, shadow)).toEqual(style)
  })
})

describe('pictures: how the drawing behaves', () => {
  it('guard: the outline follows the true curve within 0.01px, at every size and inset', () => {
    const n = Math.pow(2, 1.6)
    for (const size of [20, 24, 32, 48, 50, 64, 72, 74]) {
      for (const inset of [-4, -1, 0, 1]) {
        const r = size / 2 - inset
        let worst = 0
        for (const [px, py] of points(calc.avatarPath(size, 'squircle', inset))) {
          const x = Math.abs(px - size / 2) / r
          const y = Math.abs(py - size / 2) / r
          const f = Math.pow(x, n) + Math.pow(y, n) - 1
          const g = Math.hypot(n * Math.pow(x, n - 1), n * Math.pow(y, n - 1))
          worst = Math.max(worst, (Math.abs(f) / g) * r)
        }
        expect([size, inset, worst < 0.01]).toEqual([size, inset, true])
      }
    }
  })

  it('guard: Round is a true circle', () => {
    expect(calc.avatarPath(74, 'round')).toBe('M 0 37 A 37 37 0 0 1 74 37 A 37 37 0 0 1 0 37 Z')
  })

  it('guard: the highlight is one closed crescent over the top half, as deep as its offset', () => {
    const d = calc.avatarHighlight(74, 'squircle', 1, 1, 0)
    expect(d.match(/M/g)).toHaveLength(1)
    const p = points(d)
    expect(p.every(([, y]) => y <= 38 + 1e-6)).toBe(true)
    const mid = p.filter(([x]) => Math.abs(x - 37) < 1e-6).map(([, y]) => y)
    expect([Math.min(...mid), Math.max(...mid)]).toEqual([1, 2])
  })

  it("guard: the shadow keeps the theme's numbers and grows the spread by 1px", () => {
    expect(calc.avatarShadowBox('squircle', SHADOW).boxShadow).toBe('0 1px 3px 1px rgba(0, 0, 0, 0.18)')
    expect(calc.avatarShadowBox('round', `0 2px 5px 3px var(--a), ${LIGHT}, 0 1px red`).boxShadow).toBe('0 2px 5px 4px var(--a), 0 1px 0 1px red')
    expect(calc.avatarShadowBox('squircle', 'none').boxShadow).toBe('none')
    expect(calc.avatarShadowBox('round', SHADOW).borderRadius).toBe('50%')
  })

  it('guard: markup is safe: one id, escaped values, no way out of a style', () => {
    const s = calc.avatarSvg({ ...base, photo: 'https://example.com/a.png?x=1&y="><script>', fill: 'red;background:url(x)}' })
    expect(s.match(/ id="/g)).toHaveLength(1)
    expect(s).not.toContain('<script>')
    expect(s).not.toContain(';background')
    for (const id of [undefined, '', ':r1:', 'a b', 'a"b']) expect(() => calc.avatarSvg({ ...base, id: id as string })).toThrow(/^shape-calc: the id .*letters, digits/)
  })

  it('guard: a highlight layer with no vertical offset draws nothing, not an empty path', () => {
    const s = calc.avatarSvg({ ...base, highlight: `inset 0 0 0 1px red, ${LIGHT}` })
    expect(s).not.toContain('d=""')
    expect(s).not.toContain('red')
    expect(s).toContain('rgba(255, 255, 255, 0.85)')
  })

  it('guard: the colour under a photo stays at least 1px inside the edge, rim or not', () => {
    const at = (inset: number): string => `d="${calc.avatarPath(74, 'squircle', inset)}" style="fill:#ff9f0a"`
    const photo = 'data:image/png;base64,AAAA'
    expect(calc.avatarSvg({ ...base, photo })).toContain(at(1))
    expect(calc.avatarSvg({ ...base, photo, rim: undefined })).toContain(at(1))
    expect(calc.avatarSvg({ ...base, photo, rim: { width: 2, color: 'red' } })).toContain(at(2))
  })

  it('guard: an unresolved shadow is an error, not a solid ring', () => {
    expect(() => calc.avatarShadowBox('squircle', 'var(--shadow)')).toThrow(/^shape-calc: .*resolved/)
    expect(() => calc.avatarShadowBox('squircle', `${SHADOW}, var(--shadow)`)).toThrow(/^shape-calc: .*resolved/)
    expect(() => calc.avatarShadowBox('squircle', '0 1px var(--blur) red')).toThrow(/^shape-calc: .*resolved/)
    expect(() => calc.avatarSvg({ ...base, highlight: 'var(--sheen)' })).toThrow(/^shape-calc: .*resolved/)
  })

  it('guard: avatarLayers gives the same pieces avatarSvg draws, and a ring changes only the ring', () => {
    const photo = 'https://example.com/a.png'
    const l = calc.avatarLayers({ ...base, photo })
    const s = calc.avatarSvg({ ...base, photo })
    for (const d of [l.clip, l.body.d, l.rim?.d, ...l.highlights.map((h) => h.d)]) expect(s).toContain(`d="${d}"`)
    expect(l.photo).toBe(photo)
    expect(l.ring).toBeNull()
    const ringed = calc.avatarLayers({ ...base, photo, ring: { color: 'blue' } })
    expect({ ...ringed, ring: null }).toEqual(l)
    expect(ringed.ring?.d).toBe(calc.avatarBand(74, 'squircle', -4, 2))
  })

  it("guard: readAvatarGlass reads a theme's variables, and leaves the rim's colour live", () => {
    const vars: Record<string, string> = { '--sheen': ` ${LIGHT}`, '--shade': SHADOW, '--edge-width': '2px' }
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: (name: string) => vars[name] ?? '' }))
    try {
      const el = {} as Element
      expect(calc.readAvatarGlass(el, { rim: '--edge', highlight: '--sheen', shadow: '--shade', rimWidth: '--edge-width' })).toEqual({
        rim: { width: 2, color: 'var(--edge)' },
        highlight: LIGHT,
        shadow: SHADOW,
      })
      expect(calc.readAvatarGlass(el, { rim: '--edge', highlight: '--none' })).toEqual({ rim: { width: 1, color: 'var(--edge)' }, highlight: '', shadow: 'none' })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
