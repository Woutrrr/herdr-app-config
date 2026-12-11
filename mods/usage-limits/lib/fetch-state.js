import { nextState } from "./state.js";
import { errorReport } from "./report.js";

export const NOT_FOUND_EXIT_CODE = 127;
export const NEVER_FETCHED = { report: null, lastGood: null, installed: null };

const isSpend = (p) => p.kind === "spend";
const messageOf = (error) => String(error?.message ?? error);

export function asksSlowPlan(p, prev, now, forced) {
  if (!p.slowPlan) return false;
  const askedAt = prev?.planAskedAt;
  return forced || askedAt == null || now - askedAt >= p.slowPlan.everyS;
}

export const helperArgs = (p, withPlan) => [...(p.args ?? []), ...(withPlan && p.slowPlan ? p.slowPlan.args : [])];

const notAsked = (p) => (p.slowPlan ? { planAskedAt: null } : {});

function withSlowPlan(prev, p, next, withPlan, now) {
  if (!p.slowPlan) return next;
  if (next.report?.status !== "ok") return { ...next, planAskedAt: null };
  if (withPlan) return { ...next, planAskedAt: now };
  const planAskedAt = prev?.planAskedAt ?? null;
  const keptPlan = prev?.report?.status === "ok" ? (prev.report.plan ?? null) : null;
  if (next.report.plan != null || keptPlan == null) return { ...next, planAskedAt };
  const report = { ...next.report, plan: keptPlan };
  return { ...next, report, lastGood: report, planAskedAt };
}

export function fetchedState(prev, p, result, now, withPlan = false) {
  if (result.code === NOT_FOUND_EXIT_CODE) return { ...nextState(prev, null, false), ...notAsked(p) };
  if (isSpend(p) && result.code !== 0) return nextState(prev, errorReport(p.helper, `Couldn't count ${p.name} tokens`, now), true);
  return withSlowPlan(prev, p, nextState(prev, p.parse(result.stdout, now), true), withPlan, now);
}

export function crashedState(prev, p, error, now) {
  const report = errorReport(p.helper, messageOf(error), now);
  return isSpend(p) ? nextState(prev, report, true) : { ...prev, report, ...notAsked(p) };
}
