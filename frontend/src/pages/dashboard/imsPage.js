export function dashboardViewPath({ view = "inventory", customer, staff, product, panel, pivot } = {}) {
  const params = new URLSearchParams();
  if (view && view !== "inventory") params.set("view", view);
  if (customer) params.set("customer", customer);
  if (staff) params.set("staff", staff);
  if (product) params.set("product", product);
  if (panel) params.set("panel", panel);
  if (pivot) params.set("pivot", pivot);
  const query = params.toString();
  return query ? `/dashboard?${query}` : "/dashboard";
}

export function visitLabel(count) {
  const n = Number(count) || 0;
  return n === 1 ? "1 visit" : `${n} visits`;
}

export function saleLabel(count) {
  const n = Number(count) || 0;
  return n === 1 ? "1 sale" : `${n} sales`;
}

export function customerLabel(count) {
  const n = Number(count) || 0;
  return n === 1 ? "1 customer" : `${n} customers`;
}

export function formatInr(value) {
  return `₹${Math.round(Number(value) || 0).toLocaleString("en-IN")}`;
}

export function isWebsiteVisit(visit) {
  return visit?.source === "website" || String(visit?.id || "").startsWith("ims_order_");
}

export function visitChannel(visit) {
  return isWebsiteVisit(visit) ? "Website" : "Boutique";
}
