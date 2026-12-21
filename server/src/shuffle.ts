import { randomInt } from 'node:crypto';
import { MIN_PARTICIPANTS } from './constants.js';

/**
 * A shuffle is valid when it is a derangement of the participant list without
 * any 2-cycles:
 *   - every giver sends exactly one gift (permutation),
 *   - every recipient receives exactly one gift (permutation),
 *   - perm[i] !== i (no self-gift),
 *   - perm[perm[i]] !== i (no mutual A <-> B pair).
 */
export function isValidFullShuffle(permutation: readonly number[]): boolean {
  const n = permutation.length;
  if (n < MIN_PARTICIPANTS) return false;

  const seen = new Array<boolean>(n).fill(false);
  for (let i = 0; i < n; i += 1) {
    const recipient = permutation[i];
    if (!Number.isInteger(recipient) || recipient < 0 || recipient >= n) return false;
    if (recipient === i) return false;
    if (seen[recipient]) return false;
    seen[recipient] = true;
  }

  for (let i = 0; i < n; i += 1) {
    const recipient = permutation[i];
    if (permutation[recipient] === i) return false;
  }
  return true;
}

function fisherYates(n: number, nextInt: (maxExclusive: number) => number): number[] {
  const perm = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i -= 1) {
    const j = nextInt(i + 1);
    if (!Number.isInteger(j) || j < 0 || j > i) {
      throw new Error('Random source returned an out-of-range value.');
    }
    const tmp = perm[i];
    perm[i] = perm[j];
    perm[j] = tmp;
  }
  return perm;
}

/**
 * Sattolo's algorithm: produces a uniformly random single n-cycle. For n >= 3
 * this is always a valid full shuffle (no fixed points and no 2-cycles).
 * Used only as an astronomically unlikely fallback if rejection sampling stalls.
 */
function sattoloCycle(n: number, nextInt: (maxExclusive: number) => number): number[] {
  const perm = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i -= 1) {
    const j = nextInt(i); // 0 .. i-1, intentionally excludes i
    const tmp = perm[i];
    perm[i] = perm[j];
    perm[j] = tmp;
  }
  return perm;
}

/**
 * Uniformly samples over ALL valid full shuffles using rejection sampling on
 * Fisher-Yates permutations. Rejection sampling preserves uniformity because
 * every permutation is equally likely and the acceptance rule is symmetric.
 *
 * `nextInt` is injectable for deterministic tests. Production always uses
 * Node's CSPRNG-backed crypto.randomInt.
 */
export function generateFullShuffle(
  participantCount: number,
  nextInt: (maxExclusive: number) => number = (maxExclusive) => randomInt(maxExclusive),
): number[] {
  if (!Number.isInteger(participantCount) || participantCount < MIN_PARTICIPANTS) {
    throw new Error(`At least ${MIN_PARTICIPANTS} participants are required for a full shuffle.`);
  }

  const maxAttempts = 100_000;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const candidate = fisherYates(participantCount, nextInt);
    if (isValidFullShuffle(candidate)) return candidate;
  }

  // Mathematically this branch is effectively unreachable for n >= 3
  // (acceptance probability is roughly 0.22 for large n and 1/3 for n = 3).
  const fallback = sattoloCycle(participantCount, nextInt);
  if (!isValidFullShuffle(fallback)) {
    throw new Error('Unable to generate a valid full shuffle.');
  }
  return fallback;
}
