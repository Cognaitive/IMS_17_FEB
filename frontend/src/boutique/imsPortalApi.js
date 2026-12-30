import api from "../services/api";

export function isPortalLiveIms() {
  return import.meta.env.VITE_PORTAL_LIVE_IMS !== "false";
}

export async function fetchLivePortalCatalog() {
  const { data: json } = await api.get("/boutique/catalog");
  if (!json.success) throw new Error(json.message || "Boutique catalog failed");
  return json.data || { products: [], staff: [] };
}

export async function fetchLivePortalProducts() {
  const catalog = await fetchLivePortalCatalog();
  return catalog.products || [];
}

export async function fetchLivePortalStaff() {
  const catalog = await fetchLivePortalCatalog();
  return catalog.staff || [];
}

export async function fetchBoutiqueState() {
  const { data: json } = await api.get("/boutique/state");
  if (!json.success) throw new Error(json.message || "Boutique state failed");
  return json.data || {};
}

// Send only records that differ from the base; the server keeps everything else.
function changedRecords(baseList = [], localList = []) {
  const baseById = new Map(baseList.map((row) => [row.id, row]));
  const localById = new Map(localList.map((row) => [row.id, row]));
  const changed = (row, other) => JSON.stringify(row) !== JSON.stringify(other.get(row.id));
  return {
    base: baseList.filter((row) => changed(row, localById)),
    local: localList.filter((row) => changed(row, baseById)),
  };
}

export async function saveBoutiqueState(state, base = {}) {
  const customers = changedRecords(base.customers, state.customers);
  const visits = changedRecords(base.visits, state.visits);
  const payload = {
    customers: customers.local,
    visits: visits.local,
    brandExperts: state.brandExperts || {},
    staffCodes: state.staffCodes || {},
    regSeq: state.regSeq || 1,
    base: {
      customers: customers.base,
      visits: visits.base,
      brandExperts: base.brandExperts || {},
      staffCodes: base.staffCodes || {},
      regSeq: base.regSeq || 1,
    },
  };
  try {
    const { data: json } = await api.put("/boutique/state", payload, { timeout: 30000 });
    if (!json.success) throw new Error(json.message || "Boutique state save failed");
    return json.data;
  } catch (error) {
    if (error?.response?.status === 409) {
      const { data: json } = await api.put("/boutique/state", payload, { timeout: 30000 });
      if (!json.success) throw new Error(json.message || "Boutique state save failed");
      return json.data;
    }
    throw error;
  }
}

export async function searchLiveProducts(query) {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const products = await fetchLivePortalProducts();
  return products
    .filter(
      (p) =>
        String(p.brand || "").toLowerCase().includes(q) ||
        String(p.title || "").toLowerCase().includes(q) ||
        String(p.sku || "").toLowerCase().includes(q)
    )
    .slice(0, 40);
}
