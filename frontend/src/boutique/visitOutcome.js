export const VISIT_OUTCOMES = [
  { value: "viewed_only", label: "Visited" },
  { value: "follow_up", label: "Follow up" },
  { value: "purchased", label: "Sold" },
];

/** Detailed visit log — no sale line (use Record → Sold for price). */
export const VISIT_LOG_OUTCOMES = VISIT_OUTCOMES.filter((o) => o.value !== "purchased");

export function formatVisitOutcome(outcome) {
  const match = VISIT_OUTCOMES.find((o) => o.value === outcome);
  if (match) return match.label;
  if (outcome === "purchased") return "Sold";
  return (outcome || "").replace(/_/g, " ");
}