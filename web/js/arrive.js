// From "will I miss it?" to "when do I get there?". Pure arithmetic on odds the engine gives, so node can test it.

/**
 * miss, cx: chance of missing the planned flight, and of that flight being cancelled.
 * later:    the airline's later flights that day, soonest first: [{p, cx}], p = chance of missing that one too.
 * complete: the list is every flight that day (US schedule). Tracked flights alone miss some, so then nothing is said about the night.
 *
 * planned:   on the planned flight. It can still run late itself.
 * overnight: [low, high] chance that no flight that day gets you there. Low if every later flight had a free seat, high if none did:
 *            nobody publishes seats, so the truth is in between. null when the list isn't complete.
 * later:     the most a later flight that day can catch.
 */
export function outcome({ miss, cx = 0, later = [], complete = true }) {
  const planned = (1 - miss) * (1 - cx), high = 1 - planned;
  if (!complete) return { planned, overnight: null, later: null };
  let waiting = (1 - miss) * cx, still = miss;      // at the gate without a flight; not there yet
  for (const f of later) {
    const p = Math.min(f.p, still);                 // whoever would miss this one would have missed the one before
    waiting = (waiting + still - p) * (f.cx || 0);
    still = p;
  }
  const low = Math.min(high, waiting + still);
  return { planned, overnight: [low, high], later: high - low };
}

const whole = (p) => Math.round(p * 100);
/** Whole percent, never a false 0 or 100. */
export const percent = (p) => (p < 0.005 ? "<1%" : p > 0.995 ? ">99%" : `${whole(p)}%`);
/** [.043, .083] -> "4–8%" */
export function range([lo, hi]) {
  if (hi < 0.005) return "<1%";
  if (whole(lo) === whole(hi)) return percent(hi);
  return lo < 0.005 ? `up to ${percent(hi)}` : `${whole(lo)}–${whole(hi)}%`;
}
