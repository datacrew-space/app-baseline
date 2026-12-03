// Second values for the token swap in `checks/app.mjs` and `test/tokens.test.mjs`. A swap proves nothing when the
// second value equals the app's own, so a value is taken from these candidates only when it differs from the current one.

export const COLOURS = ["#102030", "#cc3300"];
export const FAMILIES = ["monospace", "serif"];

const plain = (value) => String(value).trim().toLowerCase();

/** The first of `candidates` whose `normalise`d form differs from that of `current`; throws when none does. */
export async function firstDifferent(candidates, current, normalise = plain) {
  const was = await normalise(current);
  for (const candidate of candidates) {
    if ((await normalise(candidate)) !== was) return candidate;
  }
  throw new Error(`none of ${candidates.join(", ")} differs from ${current}`);
}
