"use strict";

const { Product } = require("../models/Product");
const User = require("../models/User");
const Order = require("../models/Order");
const BoutiquePortalState = require("../models/BoutiquePortalState");
const { mergeBoutiqueState, snapshotState } = require("../utils/boutiqueStateMerge");

const STAFF_ROLES = ["admin", "Admin", "owner", "Owner", "staff", "Staff", "head", "Head"];

function portalRole(role) {
  const value = String(role || "").toLowerCase();
  if (value === "staff" || value === "head") return "staff";
  if (value === "owner" || value === "admin") return "owner";
  return null;
}

function staffCodeFor(user, index, savedCodes) {
  const email = String(user.email || "").toLowerCase();
  if (savedCodes && savedCodes[email]) return savedCodes[email];
  const prefix = portalRole(user.role) === "owner" ? "OWN" : "STF";
  return `${prefix}-${String(index + 1).padStart(3, "0")}`;
}

function digitsPhone(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (digits.length >= 10) return digits.slice(-10);
  return digits;
}

function formatAddress(user) {
  const addresses = Array.isArray(user.addresses) ? user.addresses : [];
  const chosen = addresses.find((item) => item && item.isDefault) || addresses[0];
  if (!chosen) return "";
  return [chosen.addressLine1, chosen.addressLine2, chosen.city, chosen.state, chosen.pincode]
    .map((part) => String(part || "").trim())
    .filter(Boolean)
    .join(", ");
}

function isPaidWebsiteOrder(order) {
  return (
    order &&
    String(order.paymentStatus || "").toLowerCase() === "paid" &&
    order.orderStatus !== "cancelled"
  );
}

function isWebsiteVisit(visit) {
  return Boolean(
    visit && (visit.source === "website" || String(visit.id || "").startsWith("ims_order_"))
  );
}

function moneyCents(value) {
  return Math.round((Number(value) || 0) * 100);
}

// Split the amount actually collected on the order across its lines.
// Weights come from the recorded item prices. Shipping is included because
// the Orders page total is the amount paid.
function allocatePaidLineCents(items, paidTotal) {
  const lines = Array.isArray(items) ? items : [];
  const cents = Math.max(0, moneyCents(paidTotal));
  if (!lines.length) return [];
  const quantities = lines.map((item) => Math.max(1, Number(item.quantity) || 1));
  const weights = lines.map((item, index) => Math.max(0, Number(item.price) || 0) * quantities[index]);
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0);
  const basis = weightSum > 0 ? weights : quantities;
  const basisSum = basis.reduce((sum, value) => sum + value, 0) || lines.length;
  const raw = basis.map((value) => (cents * value) / basisSum);
  const shares = raw.map((value) => Math.floor(value));
  let remainder = cents - shares.reduce((sum, value) => sum + value, 0);
  const order = raw
    .map((value, index) => ({ index, frac: value - Math.floor(value) }))
    .sort((a, b) => b.frac - a.frac || a.index - b.index);
  for (let i = 0; i < remainder; i += 1) shares[order[i % order.length].index] += 1;
  return shares;
}

function websiteSalesFromOrder(order, visitId, soldAt) {
  const items = Array.isArray(order.items) ? order.items : [];
  const lineCents = allocatePaidLineCents(items, order.total);
  return items.map((item, index) => {
    const quantity = Math.max(1, Number(item.quantity) || 1);
    return {
      id: `${visitId}_${index}`,
      productId: item.product ? String(item.product) : "",
      productTitle: item.name || "",
      sku: item.variantSku || item.name || "",
      quantity,
      soldPrice: lineCents[index] / 100 / quantity,
      soldAt,
      soldByStaffId: null,
      staffCode: "",
      staffName: "Website",
      orderNumber: order.orderNumber || "",
      channel: "website",
    };
  });
}

function websiteSalesMatch(existing, next) {
  if (!Array.isArray(existing) || existing.length !== next.length) return false;
  return next.every((sale, index) => {
    const current = existing[index] || {};
    return (
      String(current.id || "") === sale.id &&
      Number(current.quantity || 1) === sale.quantity &&
      Math.round((Number(current.soldPrice) || 0) * Math.max(1, Number(current.quantity) || 1) * 100) ===
        Math.round(sale.soldPrice * sale.quantity * 100) &&
      String(current.orderNumber || "") === sale.orderNumber &&
      String(current.channel || "") === "website"
    );
  });
}

function isDemoCustomer(customer) {
  const name = String((customer && customer.name) || "").trim().toLowerCase();
  const phone = String((customer && customer.phone) || "").replace(/\D/g, "");
  return name === "local walk-in" || phone === "9999990001";
}

function stripDemoCustomers(customers, visits) {
  const demoIds = new Set((customers || []).filter(isDemoCustomer).map((customer) => customer.id));
  return {
    customers: (customers || []).filter((customer) => !demoIds.has(customer.id)),
    visits: (visits || []).filter((visit) => !demoIds.has(visit.customerId)),
    changed: demoIds.size > 0,
  };
}

function customerPhone(user) {
  const mobile = digitsPhone(user.mobile);
  if (mobile.length === 10) return mobile;
  const addresses = Array.isArray(user.addresses) ? user.addresses : [];
  for (const address of addresses) {
    const phone = digitsPhone(address && address.phone);
    if (phone.length === 10) return phone;
  }
  return String(user.mobile || "").trim();
}

function applyImsCustomerDetails(customer, user) {
  const name = String(user.name || user.email || "Customer").trim();
  const email = String(user.email || "").trim();
  const phone = customerPhone(user);
  const address = formatAddress(user);
  let changed = false;
  if (customer.name !== name) {
    customer.name = name;
    changed = true;
  }
  if (customer.email !== email) {
    customer.email = email;
    changed = true;
  }
  if (customer.phone !== phone) {
    customer.phone = phone;
    changed = true;
  }
  if (address && customer.address !== address) {
    customer.address = address;
    changed = true;
  }
  return changed;
}

function latestSaleStaffByCustomer(visits) {
  const latest = new Map();
  for (const visit of visits || []) {
    for (const sale of visit.sales || []) {
      if (!sale.soldByStaffId) continue;
      const at = new Date(sale.soldAt || visit.visitDate || 0).getTime();
      const prev = latest.get(visit.customerId);
      if (!prev || at >= prev.at) {
        latest.set(visit.customerId, { staffId: sale.soldByStaffId, at });
      }
    }
  }
  return latest;
}

function syncAssignmentsFromSales(customers, visits) {
  const latest = latestSaleStaffByCustomer(visits);
  let changed = false;
  const next = (customers || []).map((customer) => {
    if (customer.assignmentSource === "owner") return customer;
    const sale = latest.get(customer.id);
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
  return { customers: next, changed };
}

function currentRevision(doc) {
  return Number(doc && doc.revision) > 0 ? Number(doc.revision) : 1;
}

function revisionFilter(revision) {
  if (revision === 1) {
    return {
      key: "default",
      $or: [{ revision: 1 }, { revision: { $exists: false } }, { revision: null }],
    };
  }
  return { key: "default", revision };
}

function publicState(doc) {
  return {
    revision: currentRevision(doc),
    customers: (doc && doc.customers) || [],
    visits: (doc && doc.visits) || [],
    brandExperts: (doc && doc.brandExperts) || {},
    staffCodes: (doc && doc.staffCodes) || {},
    regSeq: (doc && doc.regSeq) || 1,
  };
}

function actorStaffId(user) {
  if (!user) return "";
  if (user.viewAsStaffId) return String(user.viewAsStaffId);
  return String(user._id || user.id || "");
}

function isStaffActor(user) {
  return portalRole(user && user.role) === "staff";
}

function visitTouchesStaff(visit, staffId) {
  if (!visit || !staffId) return false;
  if (String(visit.assistingStaffId || "") === staffId) return true;
  return (visit.sales || []).some((sale) => String(sale.soldByStaffId || "") === staffId);
}

function customerInStaffScope(customer, visits, staffId) {
  if (!customer || !staffId) return false;
  if (String(customer.assignedStaffId || "") === staffId) return true;
  if (String(customer.createdByStaffId || "") === staffId) return true;
  return (visits || []).some(
    (visit) => visit.customerId === customer.id && visitTouchesStaff(visit, staffId)
  );
}

function staffCustomerIds(state, staffId) {
  const ids = new Set();
  for (const customer of (state && state.customers) || []) {
    if (customerInStaffScope(customer, state.visits, staffId)) ids.add(customer.id);
  }
  return ids;
}

function filterStateForStaff(state, staffId) {
  const ids = staffCustomerIds(state, staffId);
  return {
    ...state,
    customers: (state.customers || []).filter((customer) => ids.has(customer.id)),
    visits: (state.visits || []).filter((visit) => ids.has(visit.customerId)),
  };
}

function presentState(doc, user) {
  const state = publicState(doc);
  if (!isStaffActor(user)) return state;
  return filterStateForStaff(state, actorStaffId(user));
}

function indexById(list) {
  const map = new Map();
  for (const item of list || []) {
    if (item && item.id) map.set(String(item.id), item);
  }
  return map;
}

function scopeStaffWrite(base, local, server, staffId) {
  const allowed = staffCustomerIds(server, staffId);
  const serverCustomers = indexById(server.customers);
  const nextCustomers = [];
  const nextBaseCustomers = [];

  for (const customer of local.customers || []) {
    if (!customer || !customer.id) continue;
    const existing = serverCustomers.get(String(customer.id));
    if (!existing) {
      allowed.add(customer.id);
      nextCustomers.push({
        ...customer,
        createdByStaffId: staffId,
        assignedStaffId: staffId,
        assignmentSource: customer.assignmentSource || "staff",
        imsUserId: undefined,
        isOldCustomer: false,
      });
      continue;
    }
    if (!allowed.has(customer.id)) continue;
    nextCustomers.push({
      ...customer,
      assignedStaffId: existing.assignedStaffId,
      assignmentSource: existing.assignmentSource,
      createdByStaffId: existing.createdByStaffId,
      imsUserId: existing.imsUserId,
      isOldCustomer: existing.isOldCustomer,
      source: existing.source,
      registrationNumber: existing.registrationNumber || customer.registrationNumber,
    });
  }

  for (const customer of base.customers || []) {
    if (customer && allowed.has(customer.id) && serverCustomers.has(String(customer.id))) {
      nextBaseCustomers.push(customer);
    }
  }

  const localIds = new Set(nextCustomers.map((customer) => customer.id));
  const baseIds = new Set(nextBaseCustomers.map((customer) => customer.id));
  for (const customer of server.customers || []) {
    if (!allowed.has(customer.id)) continue;
    if (baseIds.has(customer.id) && !localIds.has(customer.id)) {
      nextCustomers.push(customer);
      localIds.add(customer.id);
    }
  }

  const serverVisits = indexById(server.visits);
  const nextVisits = [];
  const nextBaseVisits = [];
  for (const visit of local.visits || []) {
    if (!visit || !visit.id || !allowed.has(visit.customerId)) continue;
    const existing = serverVisits.get(String(visit.id));
    if (!existing) {
      nextVisits.push({ ...visit, assistingStaffId: staffId });
      continue;
    }
    if (!visitTouchesStaff(existing, staffId)) continue;
    nextVisits.push({
      ...visit,
      assistingStaffId: existing.assistingStaffId,
      customerId: existing.customerId,
    });
  }
  for (const visit of base.visits || []) {
    const existing = visit && serverVisits.get(String(visit.id));
    if (existing && allowed.has(existing.customerId) && visitTouchesStaff(existing, staffId)) {
      nextBaseVisits.push(visit);
    }
  }
  const localVisitIds = new Set(nextVisits.map((visit) => visit.id));
  const baseVisitIds = new Set(nextBaseVisits.map((visit) => visit.id));
  for (const visit of server.visits || []) {
    if (!allowed.has(visit.customerId) || !visitTouchesStaff(visit, staffId)) continue;
    if (baseVisitIds.has(visit.id) && !localVisitIds.has(visit.id)) {
      nextVisits.push(visit);
    }
  }

  return {
    base: {
      ...base,
      customers: nextBaseCustomers,
      visits: nextBaseVisits,
      brandExperts: server.brandExperts || {},
      staffCodes: server.staffCodes || {},
    },
    local: {
      ...local,
      customers: nextCustomers,
      visits: nextVisits,
      brandExperts: server.brandExperts || {},
      staffCodes: server.staffCodes || {},
    },
  };
}

async function ensureStateDoc() {
  let doc = await BoutiquePortalState.findOne({ key: "default" });
  if (!doc) {
    try {
      doc = await BoutiquePortalState.create({ key: "default", revision: 1 });
    } catch (error) {
      if (error && error.code === 11000) {
        doc = await BoutiquePortalState.findOne({ key: "default" });
      } else {
        throw error;
      }
    }
  }
  return doc;
}

async function casWrite(doc, next) {
  const revision = currentRevision(doc);
  return BoutiquePortalState.findOneAndUpdate(
    revisionFilter(revision),
    {
      $set: {
        customers: next.customers,
        visits: next.visits,
        brandExperts: next.brandExperts,
        staffCodes: next.staffCodes,
        regSeq: next.regSeq,
        revision: revision + 1,
      },
    },
    { new: true }
  );
}

async function computeImportedState(state) {
  const users = await User.find({ role: { $in: ["user", "User"] } })
    .select("name email mobile addresses createdAt updatedAt")
    .lean();
  const orders = await Order.find({})
    .select("user items createdAt paidAt orderNumber paymentStatus orderStatus total")
    .lean();
  const paidOrders = orders.filter(isPaidWebsiteOrder);

  const cleaned = stripDemoCustomers(state.customers, state.visits);
  const customers = cleaned.customers.map((customer) => ({ ...customer }));
  const visits = [...cleaned.visits];
  let changed = cleaned.changed;
  const byImsId = new Map(
    customers.filter((customer) => customer.imsUserId).map((customer) => [String(customer.imsUserId), customer])
  );
  let oldSeq = customers.filter((customer) => customer.isOldCustomer).length;

  for (const user of users) {
    const imsUserId = String(user._id);
    if (byImsId.has(imsUserId)) {
      if (applyImsCustomerDetails(byImsId.get(imsUserId), user)) changed = true;
      continue;
    }
    oldSeq += 1;
    const customer = {
      id: `ims_${imsUserId}`,
      imsUserId,
      isOldCustomer: true,
      source: "ims",
      registrationNumber: `OLD-${String(oldSeq).padStart(5, "0")}`,
      name: String(user.name || user.email || "Customer").trim(),
      email: String(user.email || "").trim(),
      phone: customerPhone(user),
      address: formatAddress(user),
      createdByStaffId: null,
      assignedStaffId: null,
      createdAt: (user.createdAt || user.updatedAt || new Date("2020-01-01")).toISOString
        ? new Date(user.createdAt || user.updatedAt || "2020-01-01").toISOString()
        : String(user.createdAt || user.updatedAt || "2020-01-01"),
    };
    customers.push(customer);
    byImsId.set(imsUserId, customer);
    changed = true;
  }

  const customerByImsId = byImsId;
  const orderByVisitId = new Map(orders.map((order) => [`ims_order_${String(order._id)}`, order]));
  const keptVisits = [];
  for (const visit of visits) {
    if (!isWebsiteVisit(visit)) {
      keptVisits.push(visit);
      continue;
    }
    const order = orderByVisitId.get(visit.id);
    if (!isPaidWebsiteOrder(order)) {
      changed = true;
      continue;
    }
    keptVisits.push(visit);
  }
  visits.length = 0;
  visits.push(...keptVisits);
  const existingVisitIds = new Set(visits.map((visit) => visit.id));
  for (const visit of visits) {
    const order = orderByVisitId.get(visit.id);
    if (!order || !isWebsiteVisit(visit)) continue;
    const soldAt = new Date(order.paidAt || order.createdAt || visit.visitDate || Date.now()).toISOString();
    const sales = websiteSalesFromOrder(order, visit.id, soldAt);
    const needsMeta = visit.orderNumber !== order.orderNumber || visit.source !== "website";
    if (needsMeta || !websiteSalesMatch(visit.sales, sales)) {
      visit.orderNumber = order.orderNumber || "";
      visit.source = "website";
      visit.enquiryNotes = order.orderNumber ? `Website order ${order.orderNumber}` : visit.enquiryNotes || "Website order";
      visit.sales = sales;
      visit.productsViewed = sales.map((sale) => ({
        id: sale.productId,
        sku: sale.sku,
        title: sale.productTitle,
      }));
      changed = true;
    }
  }
  for (const order of paidOrders) {
    const customer = customerByImsId.get(String(order.user));
    if (!customer) continue;
    const visitId = `ims_order_${String(order._id)}`;
    if (existingVisitIds.has(visitId)) continue;
    const soldAt = new Date(order.paidAt || order.createdAt || Date.now()).toISOString();
    const sales = websiteSalesFromOrder(order, visitId, soldAt);
    visits.push({
      id: visitId,
      customerId: customer.id,
      visitDate: soldAt,
      assistingStaffId: null,
      transferredFromStaffId: null,
      source: "website",
      orderNumber: order.orderNumber || "",
      productsViewed: sales.map((sale) => ({
        id: sale.productId,
        sku: sale.sku,
        title: sale.productTitle,
      })),
      customerThoughts: "",
      enquiryNotes: order.orderNumber ? `Website order ${order.orderNumber}` : "Website order",
      interestedIn: "",
      outcome: "purchased",
      sales,
    });
    existingVisitIds.add(visitId);
    changed = true;
  }

  const assigned = syncAssignmentsFromSales(customers, visits);
  if (assigned.changed) changed = true;

  return {
    changed,
    next: {
      customers: assigned.customers,
      visits,
      brandExperts: state.brandExperts || {},
      staffCodes: state.staffCodes || {},
      regSeq: state.regSeq || 1,
    },
  };
}

async function importOldImsCustomers(state) {
  let doc = state;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const imported = await computeImportedState(doc);
    if (!imported.changed) return doc;
    const written = await casWrite(doc, imported.next);
    if (written) return written;
    doc = await ensureStateDoc();
  }
  return doc;
}

async function loadState() {
  const doc = await ensureStateDoc();
  return importOldImsCustomers(doc);
}

function incomingState(body) {
  const state = snapshotState(body);
  const cleaned = stripDemoCustomers(state.customers, state.visits);
  return { ...state, customers: cleaned.customers, visits: cleaned.visits };
}

const getCatalog = async (req, res) => {
  try {
    const state = await ensureStateDoc();
    const staffBrands =
      portalRole(req.user && req.user.role) === "staff" && Array.isArray(req.user.allowedBrands)
        ? req.user.allowedBrands.filter(Boolean)
        : [];
    const productQuery = { sku: { $exists: true, $nin: [null, ""] } };
    if (staffBrands.length > 0) productQuery.brand = { $in: staffBrands };

    const [products, users] = await Promise.all([
      Product.find(productQuery)
        .select("sku title brand price modelNumber inventory isPublished images")
        .sort({ brand: 1, sku: 1 })
        .lean(),
      User.find({
        role: { $in: STAFF_ROLES },
      })
        .select("name email role allowedBrands")
        .sort({ name: 1 })
        .lean(),
    ]);

    const staff = users
      .map((user, index) => {
        const role = portalRole(user.role);
        if (!role) return null;
        return {
          id: String(user._id),
          name: user.name || user.email,
          email: String(user.email || "").toLowerCase(),
          role,
          staffCode: staffCodeFor(user, index, state.staffCodes),
        };
      })
      .filter(Boolean);

    return res.json({
      success: true,
      data: {
        products: products.map((product) => ({
          id: String(product._id),
          imsId: String(product._id),
          brand: product.brand || "",
          title: product.title || product.brand || product.sku || "Watch",
          sku: product.sku || product.modelNumber || "",
          price: Math.round(Number(product.price) || 0),
          inventory: Number(product.inventory) || 0,
          isPublished: Boolean(product.isPublished),
          image: Array.isArray(product.images) ? product.images.find(Boolean) || "" : "",
        })),
        staff,
      },
    });
  } catch (error) {
    console.error("Boutique catalog failed:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Could not load boutique catalog",
    });
  }
};

const getState = async (req, res) => {
  try {
    const state = await loadState();
    return res.json({
      success: true,
      data: presentState(state, req.user),
    });
  } catch (error) {
    console.error("Boutique state read failed:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Could not load boutique state",
    });
  }
};

const saveState = async (req, res) => {
  try {
    const body = req.body || {};
    const local = incomingState(body);
    // Without a base snapshot only additions are safe, so stored values are kept.
    const base = incomingState(body.base && typeof body.base === "object" ? body.base : {});

    const staffActor = isStaffActor(req.user);
    const staffId = actorStaffId(req.user);

    for (let attempt = 0; attempt < 20; attempt += 1) {
      const current = await ensureStateDoc();
      const server = snapshotState(current);
      const scoped = staffActor ? scopeStaffWrite(base, local, server, staffId) : { base, local };
      const merged = mergeBoutiqueState(scoped.base, scoped.local, server);

      const incomingIds = new Set(merged.customers.map((customer) => customer.id));
      for (const customer of current.customers || []) {
        if (customer.imsUserId && !incomingIds.has(customer.id)) {
          merged.customers.push(customer);
        }
      }

      // computeImportedState also syncs assignments from sales.
      const imported = await computeImportedState(merged);

      const written = await casWrite(current, imported.next);
      if (written) {
        return res.json({
          success: true,
          data: presentState(written, req.user),
        });
      }
    }

    return res.status(409).json({
      success: false,
      message: "Boutique state changed while saving. Please try again.",
    });
  } catch (error) {
    console.error("Boutique state save failed:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Could not save boutique state",
    });
  }
};

module.exports = {
  getCatalog,
  getState,
  saveState,
};
