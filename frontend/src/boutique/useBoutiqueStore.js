import { useEffect, useMemo, useState } from "react";
import { getState } from "./boutiqueStore";

/** Re-reads mock DB whenever staff/owner mutations fire `boutique-store-updated`. */
export function useBoutiqueStore() {
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const refresh = () => setTick((n) => n + 1);
    window.addEventListener("boutique-store-updated", refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener("boutique-store-updated", refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);

  return useMemo(() => getState(), [tick]);
}