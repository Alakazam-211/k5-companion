// A browser engine's CSS.supports, for tests: it knows the given properties,
// and Apple's also has the two declarations only Apple's engine reads
// (shape-calc.mjs APPLE_SIGNS). Takes a property and a value, or a whole
// condition. `lacks`: a piece of a value it can't read (`arc to`).

const APPLE_ONLY: Readonly<Record<string, string>> = { font: "-apple-system-body", "-webkit-initial-letter": "1" };

/** A condition's declarations, `(prop: value)`, whatever brackets the value has. */
function declarations(condition: string, read: (prop: string, value: string) => boolean): string {
  let out = "";
  for (let i = 0; i < condition.length; ) {
    const start = condition[i] === "(" ? /^\(([\w-]+): /.exec(condition.slice(i)) : null;
    if (!start) {
      out += condition[i++];
      continue;
    }
    let depth = 0;
    let end = i;
    do {
      if (condition[end] === "(") depth++;
      if (condition[end] === ")") depth--;
      end++;
    } while (depth && end < condition.length);
    out += ` ${read(start[1], condition.slice(i + start[0].length, end - 1))} `;
    i = end;
  }
  return out;
}

export function cssEngine(props: readonly string[], apple = false, lacks?: string): { supports: (prop: string, value?: string) => boolean } {
  const knows = (prop: string, value: string) => (props.includes(prop) && !(lacks && value.includes(lacks))) || (apple && APPLE_ONLY[prop] === value);
  return {
    supports(prop, value) {
      if (value !== undefined) return knows(prop, value);
      const js = declarations(prop, knows)
        .replace(/\band\b/g, "&&")
        .replace(/\bor\b/g, "||")
        .replace(/\bnot\b/g, "!");
      if (!/^(?:true|false|&&|\|\||[!()\s])+$/.test(js)) throw new Error(`not a condition this reads: ${prop}`);
      return Boolean(new Function(`return ${js}`)());
    },
  };
}
