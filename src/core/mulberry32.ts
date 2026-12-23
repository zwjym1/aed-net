export type Rng = () => number;

export function createMulberry32(seed: number): Rng {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function uniform(rng: Rng, min = 0, max = 1): number {
  return min + (max - min) * rng();
}

export function choiceWeighted<T>(
  rng: Rng,
  items: readonly T[],
  weights: readonly number[],
): T {
  if (items.length === 0 || items.length !== weights.length) {
    throw new Error("items and weights must be non-empty and have the same length");
  }

  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (total <= 0) {
    throw new Error("total weight must be positive");
  }

  let threshold = rng() * total;
  for (let i = 0; i < items.length; i += 1) {
    threshold -= weights[i];
    if (threshold < 0) {
      return items[i];
    }
  }

  return items[items.length - 1];
}
