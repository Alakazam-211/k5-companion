// A browser engine's CSS.supports, for tests: it knows the given properties,
// and Apple's also has the two declarations only Apple's engine reads
// (shape-calc.mjs APPLE_SIGNS). Takes a property and a value, or a whole
// condition.

const APPLE_ONLY: Readonly<Record<string, string>> = { font: "-apple-system-body", "-webkit-initial-letter": "1" };

export function cssEngine(props: readonly string[], apple = false): { supports: (prop: string, value?: string) => boolean } {
  const knows = (prop: string, value: string) => props.includes(prop) || (apple && APPLE_ONLY[prop] === value);
  return {
    supports(prop, value) {
      if (value !== undefined) return knows(prop, value);
      const js = prop
        .replace(/\(([\w-]+): ((?:[^()]|\([^()]*\))*)\)/g, (_, p: string, v: string) => ` ${knows(p, v)} `)
        .replace(/\band\b/g, "&&")
        .replace(/\bor\b/g, "||")
        .replace(/\bnot\b/g, "!");
      if (!/^(?:true|false|&&|\|\||[!()\s])+$/.test(js)) throw new Error(`not a condition this reads: ${prop}`);
      return Boolean(new Function(`return ${js}`)());
    },
  };
}
