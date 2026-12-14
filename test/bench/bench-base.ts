// The folder the benchmarks build the base commit in, and the verdict on the head's times against it
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
export const BASE_DIR = path.join(root, "build/bench-base");

export const mean = (values: number[]) =>
  values.reduce((a, b) => a + b, 0) / values.length;

export const spread = (values: number[]) => {
  const m = mean(values);
  return Math.sqrt(mean(values.map((v) => (v - m) ** 2))) / m;
};

// Student's t at 97.5% for 1 to 30 degrees of freedom. More than 30 use the
// value for 30.
const T975 = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201,
  2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074,
  2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042,
];

export interface Change {
  change: number;
  low: number;
  high: number;
}

export type Verdict = "slower" | "faster" | "no change" | "noisy";

export function change(head: number[], base: number[]): Change {
  const logs = head.map((h, i) => Math.log(h / base[i]));
  const n = logs.length;
  const m = mean(logs);
  const sd = Math.sqrt(
    logs.reduce((sum, x) => sum + (x - m) ** 2, 0) / Math.max(1, n - 1),
  );
  const half = (T975[Math.min(n - 1, 30) - 1] * sd) / Math.sqrt(n);
  return {
    change: Math.exp(m) - 1,
    low: Math.exp(m - half) - 1,
    high: Math.exp(m + half) - 1,
  };
}

// Babylon.js's limit on the spread of either side's rounds
export const NOISY = 0.1;

export function verdict(
  c: Change,
  headSpread: number,
  baseSpread: number,
  threshold: number,
): Verdict {
  if (headSpread > NOISY || baseSpread > NOISY) {
    return "noisy";
  }
  if (c.low > 0 && c.change > threshold) {
    return "slower";
  }
  if (c.high < 0 && -c.change > threshold) {
    return "faster";
  }
  return "no change";
}

const signed = (value: number) =>
  `${value < 0 ? "-" : "+"}${Math.abs(value * 100).toFixed(1)}`;

export function changeText(c: Change & { verdict: Verdict }) {
  return Number.isFinite(c.change)
    ? `${signed(c.change)}% (${signed(c.low)} to ${signed(c.high)}) ${c.verdict}`
    : "";
}
