import { sum } from "./values.js";
import type { Movement } from "./weekly.js";

export function differences(plan: Movement[], actual: Movement[]) {
  const key = (m: Movement) => JSON.stringify([m.direction, m.description.trim(), m.party.trim()]);
  return [...new Set([...plan, ...actual].map(key))].flatMap((k) => {
    const p = sum(plan.filter((m) => key(m) === k).map((m) => m.amount)); const a = sum(actual.filter((m) => key(m) === k).map((m) => m.amount));
    return p.eq(a) ? [] : [{ key: JSON.parse(k) as string[], planned: p.toString(), actual: a.toString(), delta: a.minus(p).toString() }];
  });
}
