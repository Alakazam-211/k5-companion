/** The squircle of a pill whose words can wrap (curve.css). A squircle's
 *  corner is half the pill's height, and an element can't read its own: this
 *  empty layer is the size container that can. Put it first inside a pill
 *  with the class `k2-pill-fit`, whose fill is also said as --k2-fill. It
 *  costs a little layout, so only where a pill really can wrap, and never in
 *  every row of a list. Nothing in Round. */
export function PillCurve() {
  return <span aria-hidden className="k2-pill-curve" />;
}
