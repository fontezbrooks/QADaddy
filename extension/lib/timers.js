// Pure: which recorded calls a timer of the page made, as far as the distances between equal calls tell.
import { endOf, startedAt } from './har.ts';

// Shorter ones are no period: a page can send two equal calls at once.
const MIN_PERIOD_MS = 1_000;
// How far one distance may be off from another: a part of it, and never more than this.
const SLACK = 0.05;
const MAX_SLACK_MS = 500;

/**
 * Which of the `caused` calls came from a timer that only happened to fire right after an action, on whatever page it was learned.
 * `kept` are the calls in the order they were sent, and `keyOf(index)` is the same for equal ones. A call that followed from no
 * action gives the period: its distance to the equal one before it. A caused call that has an equal one just as far away, before or
 * after it, is from that timer. One that a click made on another page has some other distance. Two calls alone say nothing.
 */
export function timerCalls(kept, caused, keyOf) {
  const equal = new Map();
  kept.forEach((_, index) => equal.set(keyOf(index), [...equal.get(keyOf(index)) ?? [], index]));
  // Some timers run from start to start, others from the answer to the next start.
  const distances = (from, to) => [startedAt, endOf].map((timeOf) => startedAt(kept[to]) - timeOf(kept[from]));
  const isPeriod = ({ from, to, apart }, index, other) => {
    if ([from, to].includes(index) && [from, to].includes(other)) return false;
    const own = distances(Math.min(index, other), Math.max(index, other));
    return own.some((distance, at) => Math.abs(distance - apart[at]) <= Math.min(MAX_SLACK_MS, SLACK * apart[0]));
  };
  return new Set([...equal.values()].flatMap((calls) => {
    const periods = calls.slice(1).map((to, at) => ({ from: calls[at], to, apart: distances(calls[at], to) })).filter(({ to, apart }) => !caused.has(to) && apart[0] > MIN_PERIOD_MS);
    return calls.filter((index) => caused.has(index) && periods.some((period) => calls.some((other) => other !== index && isPeriod(period, index, other))));
  }));
}
