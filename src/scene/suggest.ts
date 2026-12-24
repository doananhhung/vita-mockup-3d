/** "Did you mean" support for unknown scene keys and CLI options. */

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const substitution = previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1);
      row.push(Math.min(previous[j]! + 1, row[j - 1]! + 1, substitution));
    }
    previous = row;
  }
  return previous[b.length]!;
}

/**
 * The place the name belongs to when it is valid elsewhere, else the closest candidate (ignoring
 * case), else the whole list.
 */
export function describeUnknownName(
  kind: string,
  name: string,
  candidates: readonly string[],
  elsewhere: readonly string[] = [],
): string {
  if (elsewhere.length) return `Unknown ${kind} "${name}" here. It belongs at ${elsewhere.join(" or ")}.`;
  let best: string | undefined;
  let bestDistance = Infinity;
  for (const candidate of candidates) {
    const distance = editDistance(name.toLowerCase(), candidate.toLowerCase());
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  // Two edits turn one short name into almost any other.
  const allowed = name.length < 5 ? 1 : Math.max(2, Math.floor(name.length / 2));
  const hint =
    best !== undefined && bestDistance <= allowed
      ? `Did you mean "${best}"?`
      : `Valid ${kind}s: ${candidates.join(", ")}.`;
  return `Unknown ${kind} "${name}". ${hint}`;
}
