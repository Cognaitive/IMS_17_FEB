import { createInitialState } from "./seed";

const STORAGE_KEY = "samay_boutique_local_ims_v1";
/** Bump when IMS staff/product catalog in seed changes — refreshes catalog in saved mock data. */
const MOCK_DATA_VERSION = 5;
let persistTimer = null;
let persistPending = false;
let persistInFlight = false;
let persistCount = 0;

function crmSnapshot(state) {
  return {
    customers: state?.customers || [],
    visits: state?.visits || [],
    brandExperts: state?.brandExperts || {},
    staffCodes: state?.staffCodes || {},
    regSeq: state?.regSeq || 1,
  };
}

function crmChanged(a, b) {
  return JSON.stringify(crmSnapshot(a)) !== JSON.stringify(crmSnapshot(b));
}

// The base snapshot lives in the same storage entry as the edits made on top of it.
function adoptRemote(state, remote) {
  const crm = crmSnapshot(remote);
  const brandExperts = { ...crm.brandExperts };
  for (const brand of uniqueBrands(state.products)) {
    if (brandExperts[brand] == null) brandExperts[brand] = null;
  }
  const staff = (state.staff || []).map((s) =>
    crm.staffCodes[s.email] ? { ...s, staffCode: crm.staffCodes[s.email] } : s
  );
  return syncAssignmentsFromSales(
    syncSaleStaffLabels({
      ...state,
      ...crm,
      staff,
      brandExperts,
      syncBase: { ...crm, revision: remote?.revision || 1 },
      syncDirty: false,
    })
  );
}

function uniqueBrands(products) {
  const seen = new Set();
  const brands = [];
  for (const p of products || []) {
    if (p.brand && !seen.has(p.brand)) {
      seen.add(p.brand);
      brands.push(p.brand);
    }
  }
  return brands;
}

function migrateToBrandExperts(state) {
  const experts = { ...(state.brandExperts || {}) };
  for (const p of state.products || []) {
    if (p.brand && p.expertStaffId && experts[p.brand] == null) {
      experts[p.brand] = p.expertStaffId;
    }
  }
  const fresh = createInitialState();
  for (const brand of uniqueBrands(fresh.products)) {
    if (experts[brand] == null && fresh.brandExperts?.[brand]) {
      experts[brand] = fresh.brandExperts[brand];
    }
  }
  const products = (state.products || []).map(({ expertStaffId: _e, ...p }) => p);
  return { ...state, products, brandExperts: experts, mockDataVersion: MOCK_DATA_VERSION };
}

function uid(prefix) {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

function mergeCatalogFromSeed(state) {
  const fresh = createInitialState();
  const prev = state.brandExperts || {};
  const brandExperts = {};
  for (const brand of uniqueBrands(fresh.products)) {
    brandExperts[brand] = prev[brand] ?? fresh.brandExperts?.[brand] ?? null;
  }
  return {
    ...state,
    staff: fresh.staff,
    products: fresh.products,
    brandExperts,
    mockDataVersion: MOCK_DATA_VERSION,
  };
}

function loadRaw() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      let state = JSON.parse(raw);
      const catalogOk =
        (state.staff?.length ?? 0) > 0 &&
        (state.products?.length ?? 0) >= 1 &&
        state.mockDataVersion >= MOCK_DATA_VERSION;
      if (!catalogOk) {
        state = mergeCatalogFromSeed(state);
      }
      let needsSave = !catalogOk;
      if ((state.mockDataVersion ?? 0) < MOCK_DATA_VERSION || !state.brandExperts) {
        state = migrateToBrandExperts(state);
        needsSave = true;
      }
      const labeled = syncSaleStaffLabels(state);
      const synced = syncAssignmentsFromSales(labeled);
      if (synced !== state) needsSave = true;
      if (needsSave) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(synced));
      }
      return synced;
    }
  } catch {
    /* ignore */
  }
  return createInitialState();
}

async function flushRemote() {
  const { isPortalLiveIms, saveBoutiqueState } = await import("./imsPortalApi");
  if (!isPortalLiveIms()) return;
  const state = loadRaw();
  if (!state.syncDirty) return;
  const sent = crmSnapshot(state);
  const merged = await saveBoutiqueState(sent, state.syncBase);
  const current = loadRaw();
  if (!crmChanged(current, sent)) {
    save(adoptRemote(current, merged), { persist: false });
    return;
  }
  // Edits made while saving: rebase on what was sent so only those edits go next.
  save({ ...current, syncBase: { ...sent, revision: merged.revision }, syncDirty: true });
}

function persistRemote() {
  if (typeof window === "undefined") return;
  persistPending = true;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(async () => {
    persistPending = false;
    if (persistInFlight) return;
    persistInFlight = true;
    persistCount += 1;
    try {
      // One save at a time, including across tabs that share this storage.
      if (navigator.locks) await navigator.locks.request(STORAGE_KEY, flushRemote);
      else await flushRemote();
    } catch (err) {
      // Unsaved edits stay marked dirty and the next refresh retries them.
      console.warn("Boutique state save failed", err);
      persistPending = false;
      clearTimeout(persistTimer);
      return;
    } finally {
      persistInFlight = false;
    }
    if (persistPending) persistRemote();
  }, 250);
}

function save(state, { persist = true } = {}) {
  let next = state;
  if (persist) {
    next = { ...state, syncBase: state.syncBase || crmSnapshot(loadRaw()), syncDirty: true };
  }
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("boutique-store-updated"));
  }
  if (persist) persistRemote();
  return next;
}

export function getState() {
  return loadRaw();
}

export function resetMockData() {
  return save(createInitialState());
}

export function nextRegistrationNumber(state) {
  const year = new Date().getFullYear();
  const seq = (state.regSeq || 1) + 1;
  state.regSeq = seq;
  return `SW-${year}-${String(seq).padStart(5, "0")}`;
}

export function listStaff() {
  return getState().staff;
}

export function getStaff(id) {
  return getState().staff.find((s) => s.id === id) || null;
}

/** Always show the current staff registry name (matches owner + staff login). */
export function staffDisplay(soldByStaffId, saleFallback = {}) {
  const s = getStaff(soldByStaffId);
  return {
    name: s?.name || saleFallback.staffName || "—",
    staffCode: s?.staffCode || saleFallback.staffCode || "—",
  };
}

function syncSaleStaffLabels(state) {
  const staffById = Object.fromEntries(state.staff.map((s) => [s.id, s]));
  let changed = false;
  const visits = state.visits.map((v) => ({
    ...v,
    sales: (v.sales || []).map((sale) => {
      const s = staffById[sale.soldByStaffId];
      if (!s) return sale;
      if (sale.staffName === s.name && sale.staffCode === s.staffCode) return sale;
      changed = true;
      return { ...sale, staffName: s.name, staffCode: s.staffCode };
    }),
  }));
  return changed ? { ...state, visits } : state;
}

function latestSaleStaffByCustomer(visits) {
  const latest = {};
  for (const visit of visits || []) {
    for (const sale of visit.sales || []) {
      if (!sale.soldByStaffId) continue;
      const at = new Date(sale.soldAt || visit.visitDate || 0).getTime();
      const prev = latest[visit.customerId];
      if (!prev || at >= prev.at) {
        latest[visit.customerId] = { staffId: sale.soldByStaffId, at };
      }
    }
  }
  return latest;
}

/** Fill assignment from the latest sale unless the owner already chose a staff member. */
function syncAssignmentsFromSales(state) {
  const latest = latestSaleStaffByCustomer(state.visits);
  let changed = false;
  const customers = (state.customers || []).map((customer) => {
    if (customer.assignmentSource === "owner") return customer;
    const sale = latest[customer.id];
    if (!sale) return customer;
    if (customer.assignedStaffId && customer.assignmentSource !== "sale") return customer;
    if (customer.assignedStaffId === sale.staffId && customer.assignmentSource === "sale") {
      return customer;
    }
    changed = true;
    return {
      ...customer,
      assignedStaffId: sale.staffId,
      assignmentSource: "sale",
    };
  });
  return changed ? { ...state, customers } : state;
}

export function updateStaffCode(staffId, staffCode) {
  const state = loadRaw();
  const nextCode = staffCode.trim().toUpperCase();
  state.staff = state.staff.map((s) =>
    s.id === staffId ? { ...s, staffCode: nextCode } : s
  );
  const updated = state.staff.find((s) => s.id === staffId);
  if (updated?.email) {
    state.staffCodes = { ...(state.staffCodes || {}), [updated.email.toLowerCase()]: nextCode };
  }
  save(state);
  return updated;
}

const NEW_CUSTOMER_DAYS = 7;

export function isCustomerNew(customer, days = NEW_CUSTOMER_DAYS) {
  if (!customer?.createdAt || customer.isOldCustomer) return false;
  const ageMs = Date.now() - new Date(customer.createdAt).getTime();
  return ageMs >= 0 && ageMs < days * 24 * 60 * 60 * 1000;
}

export function isOldCustomer(customer) {
  return Boolean(customer?.isOldCustomer);
}

/** All customers, newest registrations first — visible to every staff login. */
export function listAllCustomers() {
  return loadRaw()
    .customers.slice()
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
}

export function getLatestVisitForCustomer(customerId) {
  return listVisitsForCustomer(customerId)[0] || null;
}

export function searchCustomers(query) {
  const q = (query || "").trim().toLowerCase();
  const customers = listAllCustomers();
  if (!q) return customers;
  return customers.filter(
    (c) =>
      c.phone.includes(q) ||
      c.name.toLowerCase().includes(q) ||
      c.registrationNumber.toLowerCase().includes(q) ||
      (c.email && c.email.toLowerCase().includes(q))
  );
}

export function getCustomer(id) {
  return loadRaw().customers.find((c) => c.id === id) || null;
}

export function getCustomerByPhoneAndReg(phone, registrationNumber) {
  const p = (phone || "").trim();
  const r = (registrationNumber || "").trim().toUpperCase();
  return (
    loadRaw().customers.find(
      (c) => c.phone === p && c.registrationNumber.toUpperCase() === r
    ) || null
  );
}

export function getCustomerByNameAndPhone(name, phone) {
  const p = (phone || "").trim();
  const n = (name || "").trim().toLowerCase();
  return (
    loadRaw().customers.find(
      (c) => c.phone === p && c.name.trim().toLowerCase() === n
    ) || null
  );
}

export function getCustomerByPhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  const needle = digits.length <= 10 ? digits : digits.slice(-10);
  if (needle.length < 10) return null;
  return (
    loadRaw().customers.find((c) => {
      const cp = String(c.phone || "").replace(/\D/g, "");
      const c10 = cp.length <= 10 ? cp : cp.slice(-10);
      return c10 === needle;
    }) || null
  );
}

export function createCustomer({
  name,
  email,
  phone,
  address,
  assignedStaffId,
  createdByStaffId,
}) {
  const state = loadRaw();
  const registrationNumber = nextRegistrationNumber(state);
  const customer = {
    id: uid("c"),
    registrationNumber,
    name: name.trim(),
    email: (email || "").trim(),
    phone: phone.trim(),
    address: (address || "").trim(),
    createdByStaffId: createdByStaffId || assignedStaffId || null,
    assignedStaffId: assignedStaffId || createdByStaffId || null,
    createdAt: new Date().toISOString(),
  };
  state.customers.push(customer);
  save(state);
  return customer;
}

export function updateCustomerAddress(customerId, address) {
  const state = loadRaw();
  state.customers = state.customers.map((c) =>
    c.id === customerId ? { ...c, address: (address || "").trim() } : c
  );
  save(state);
  return getCustomer(customerId);
}

export function assignStaff(customerId, staffId) {
  const state = loadRaw();
  state.customers = state.customers.map((c) =>
    c.id === customerId
      ? { ...c, assignedStaffId: staffId || null, assignmentSource: "owner" }
      : c
  );
  save(state);
  return getCustomer(customerId);
}

/** Staff hands customer to another consultant; updates assignment + latest visit. */
export function transferCustomerToStaff(customerId, newStaffId) {
  if (!newStaffId) return null;
  const state = loadRaw();
  const prev = state.customers.find((c) => c.id === customerId);
  if (!prev) return null;
  if (prev.assignedStaffId === newStaffId) {
    return getCustomer(customerId);
  }
  state.customers = state.customers.map((c) =>
    c.id === customerId
      ? { ...c, assignedStaffId: newStaffId, assignmentSource: "owner" }
      : c
  );
  const latest = state.visits
    .filter((v) => v.customerId === customerId)
    .sort((a, b) => new Date(b.visitDate) - new Date(a.visitDate))[0];
  if (latest && latest.assistingStaffId !== newStaffId) {
    state.visits = state.visits.map((v) =>
      v.id === latest.id
        ? {
            ...v,
            transferredFromStaffId: v.assistingStaffId,
            assistingStaffId: newStaffId,
          }
        : v
    );
  }
  save(state);
  return getCustomer(customerId);
}

export function listVisitsForCustomer(customerId) {
  return loadRaw()
    .visits.filter((v) => v.customerId === customerId)
    .sort((a, b) => new Date(b.visitDate) - new Date(a.visitDate));
}

export function addVisit({
  customerId,
  assistingStaffId,
  productsViewed = [],
  customerThoughts = "",
  enquiryNotes = "",
  interestedIn = "",
  outcome = "viewed_only",
}) {
  const state = loadRaw();
  const visit = {
    id: uid("v"),
    customerId,
    visitDate: new Date().toISOString(),
    assistingStaffId,
    transferredFromStaffId: null,
    productsViewed,
    customerThoughts,
    enquiryNotes,
    interestedIn,
    outcome,
    sales: [],
  };
  state.visits.push(visit);
  save(state);
  return visit;
}

export function transferVisitStaff(visitId, newStaffId) {
  const state = loadRaw();
  state.visits = state.visits.map((v) => {
    if (v.id !== visitId) return v;
    return {
      ...v,
      transferredFromStaffId: v.assistingStaffId,
      assistingStaffId: newStaffId,
    };
  });
  save(state);
  return state.visits.find((v) => v.id === visitId);
}

export function addSaleToVisit(visitId, { product, soldPrice, quantity, staff }) {
  const state = loadRaw();
  const visit = state.visits.find((v) => v.id === visitId);
  const sale = {
    id: uid("sale"),
    productId: product.id,
    productTitle: product.title,
    sku: product.sku,
    quantity: quantity || 1,
    soldPrice: Number(soldPrice),
    soldAt: new Date().toISOString(),
    soldByStaffId: staff.id,
    staffCode: staff.staffCode,
    staffName: staff.name,
  };
  state.visits = state.visits.map((v) => {
    if (v.id !== visitId) return v;
    return {
      ...v,
      outcome: "purchased",
      sales: [...(v.sales || []), sale],
    };
  });
  if (visit?.customerId && staff?.id) {
    state.customers = state.customers.map((c) =>
      c.id === visit.customerId
        ? { ...c, assignedStaffId: staff.id, assignmentSource: "sale" }
        : c
    );
  }
  save(state);
  return sale;
}

function brandExpertsMap() {
  return loadRaw().brandExperts || {};
}

export function listProducts() {
  const experts = brandExpertsMap();
  return loadRaw().products.map((p) => ({
    ...p,
    expertStaffId: experts[p.brand] ?? null,
  }));
}

/** Unique brands in catalog with how many models/SKUs exist. */
export function listBrandCatalog() {
  const counts = {};
  for (const p of loadRaw().products) {
    if (!p.brand) continue;
    counts[p.brand] = (counts[p.brand] || 0) + 1;
  }
  return uniqueBrands(loadRaw().products).map((brand) => ({
    brand,
    modelCount: counts[brand] || 0,
  }));
}

export function getBrandExpertStaffId(brand) {
  if (!brand) return null;
  return brandExpertsMap()[brand] || null;
}

export function getProductExpertStaffId(productId) {
  const product = listProducts().find((p) => p.id === productId);
  return product?.expertStaffId || null;
}

/** Owner assigns one floor specialist per brand (all models under that brand). */
export function setBrandExpertStaff(brand, staffId) {
  const state = loadRaw();
  state.brandExperts = {
    ...(state.brandExperts || {}),
    [brand]: staffId || null,
  };
  save(state);
  return getBrandExpertStaffId(brand);
}

/** @deprecated use setBrandExpertStaff — picks brand from product id. */
export function setProductExpertStaff(productId, staffId) {
  const product = loadRaw().products.find((p) => p.id === productId);
  if (!product?.brand) return null;
  setBrandExpertStaff(product.brand, staffId);
  return listProducts().find((p) => p.id === productId);
}

/** Brands this staff is the owner’s recommended specialist for. */
export function getExpertBrandsForStaff(staffId) {
  if (!staffId) return [];
  const experts = brandExpertsMap();
  return Object.entries(experts)
    .filter(([, id]) => id === staffId)
    .map(([brand]) => brand)
    .sort((a, b) => a.localeCompare(b));
}

/** Products this staff is recommended for (all SKUs in their assigned brands). */
export function getExpertProductsForStaff(staffId) {
  const brands = new Set(getExpertBrandsForStaff(staffId));
  if (brands.size === 0) return [];
  return listProducts().filter((p) => brands.has(p.brand));
}

/** Last IMS live sync metadata (products/staff from store API). */
export function getImsLiveMeta() {
  const s = loadRaw();
  return {
    live: Boolean(s.imsLiveSyncedAt),
    syncedAt: s.imsLiveSyncedAt || null,
    productCount: s.products?.length ?? 0,
    staffCount: s.staff?.filter((x) => x.role === "staff")?.length ?? 0,
  };
}

/**
 * Pull real watches + IMS staff from live store API; visits/customers stay local until CRM API exists.
 */
export async function refreshLiveImsCatalog() {
  const { isPortalLiveIms, fetchLivePortalCatalog, fetchBoutiqueState } = await import(
    "./imsPortalApi"
  );
  if (!isPortalLiveIms()) return null;
  if (persistPending || persistInFlight) return null;
  const countAtStart = persistCount;
  const revisionAtStart = loadRaw().syncBase?.revision;

  const catalog = await fetchLivePortalCatalog();
  const remote = await fetchBoutiqueState().catch(() => null);
  const liveProducts = catalog.products || [];
  const liveStaffRaw = catalog.staff || [];
  if (persistPending || persistInFlight || countAtStart !== persistCount) return null;
  const state = loadRaw();

  const products = liveProducts.map((p) => ({
    id: p.imsId || p.id,
    imsId: p.imsId || p.id,
    brand: p.brand,
    title: p.title,
    sku: p.sku,
    price: p.price,
    inventory: p.inventory,
    isPublished: p.isPublished,
    image: p.image || "",
  }));

  const staffCodes = { ...((!state.syncDirty && remote?.staffCodes) || state.staffCodes || {}) };
  const staff = liveStaffRaw.map((s) => {
    const email = String(s.email || "").toLowerCase();
    return {
      id: s.id,
      name: s.name,
      email,
      staffCode: staffCodes[email] || s.staffCode,
      role: s.role === "owner" ? "owner" : "staff",
    };
  });

  let next = {
    ...state,
    products,
    staff,
    imsLiveSyncedAt: new Date().toISOString(),
    mockDataVersion: MOCK_DATA_VERSION,
  };
  const movedMeanwhile = state.syncBase?.revision !== revisionAtStart;
  if (remote && !state.syncDirty && !movedMeanwhile) next = adoptRemote(next, remote);

  save(syncAssignmentsFromSales(syncSaleStaffLabels(next)), { persist: Boolean(state.syncDirty) });
  return {
    productCount: products.length,
    staffCount: staff.filter((s) => s.role === "staff").length,
    syncedAt: next.imsLiveSyncedAt,
  };
}