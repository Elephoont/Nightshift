// Line-by-line differences, for showing what a run changed.

const CONTEXT = 3;
/** Beyond this many differing lines, looking for the shortest answer takes too long. */
const MAX_STEPS = 1_000;

type Op = [" " | "-" | "+", string];

/** Myers' algorithm, on what's left after the start and end that both have in common. */
function middle(a: string[], b: string[]): Op[] {
  const all = (): Op[] => [...a.map((l): Op => ["-", l]), ...b.map((l): Op => ["+", l])];
  if (!a.length || !b.length) return all();
  const furthest = new Map<number, number>([[1, 0]]);
  const history: Map<number, number>[] = [];
  const goesDown = (v: Map<number, number>, k: number, d: number) => k === -d || (k !== d && v.get(k - 1)! < v.get(k + 1)!);
  for (let d = 0; ; d++) {
    if (d > Math.min(a.length + b.length, MAX_STEPS)) return all();
    history.push(new Map(furthest));
    let done = false;
    for (let k = -d; k <= d && !done; k += 2) {
      let x = goesDown(furthest, k, d) ? furthest.get(k + 1)! : furthest.get(k - 1)! + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++;
      furthest.set(k, x);
      done = x >= a.length && x - k >= b.length;
    }
    if (done) break;
  }
  const ops: Op[] = [];
  let x = a.length;
  let y = b.length;
  for (let d = history.length - 1; d >= 0; d--) {
    const v = history[d];
    const k = x - y;
    const down = goesDown(v, k, d);
    const fromX = d === 0 ? 0 : v.get(down ? k + 1 : k - 1)!;
    const fromY = d === 0 ? 0 : fromX - (down ? k + 1 : k - 1);
    while (x > fromX && y > fromY && a[x - 1] === b[y - 1]) (ops.push([" ", a[--x]]), y--);
    if (d === 0) break;
    ops.push(down ? ["+", b[--y]] : ["-", a[--x]]);
  }
  return ops.reverse();
}

const linesOf = (text: string) => (text ? text.replace(/\n$/, "").split("\n") : []);

/** Changed lines start with - or +, with a few lines around them. Empty if only the last line break differs. */
export function lineDiff(before: string, after: string): string {
  const a = linesOf(before);
  const b = linesOf(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const same = (l: string): Op => [" ", l];
  const ops = [...a.slice(0, start).map(same), ...middle(a.slice(start, a.length - end), b.slice(start, b.length - end)), ...a.slice(a.length - end).map(same)];

  const shown = new Set<number>();
  ops.forEach(([sign], i) => {
    if (sign !== " ") for (let n = Math.max(0, i - CONTEXT); n <= Math.min(ops.length - 1, i + CONTEXT); n++) shown.add(n);
  });
  const out: string[] = [];
  let lineB = 1;
  ops.forEach(([sign, line], i) => {
    if (shown.has(i)) {
      if (!shown.has(i - 1)) out.push(`@@ line ${lineB} @@`);
      out.push(sign + line.replace(/\r$/, ""));
    }
    if (sign !== "-") lineB++;
  });
  return out.join("\n");
}
