/** Calendar day key (local boutique date) for grouping visits. */
export function visitDayKey(iso) {
  const d = new Date(iso);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatDayLabel(dayKey) {
  const [y, m, d] = dayKey.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** Per-day footfall: visited, purchased vs view-only, full customer + visit detail. */
export function buildDailyBoutiqueDays(state) {
  const customerById = Object.fromEntries(state.customers.map((c) => [c.id, c]));
  const staffById = Object.fromEntries(state.staff.map((s) => [s.id, s]));
  const buckets = {};

  for (const visit of state.visits) {
    const key = visitDayKey(visit.visitDate);
    if (!buckets[key]) buckets[key] = [];
    const customer = customerById[visit.customerId];
    const sales = visit.sales || [];
    buckets[key].push({
      visitId: visit.id,
      visitDate: visit.visitDate,
      outcome: visit.outcome,
      hasSales: sales.length > 0,
      staffName: staffById[visit.assistingStaffId]?.name || "—",
      staffCode: staffById[visit.assistingStaffId]?.staffCode || "—",
      transferredFromStaffId: visit.transferredFromStaffId,
      transferredFromName: visit.transferredFromStaffId
        ? staffById[visit.transferredFromStaffId]?.name
        : null,
      customerThoughts: visit.customerThoughts,
      enquiryNotes: visit.enquiryNotes,
      interestedIn: visit.interestedIn,
      productsViewed: visit.productsViewed || [],
      sales,
      customer: customer
        ? {
            id: customer.id,
            name: customer.name,
            phone: customer.phone,
            email: customer.email || "",
            address: customer.address || "",
            registrationNumber: customer.registrationNumber,
          }
        : {
            id: visit.customerId,
            name: "—",
            phone: "",
            email: "",
            address: "",
            registrationNumber: "",
          },
    });
  }

  return Object.entries(buckets)
    .map(([dayKey, visits]) => {
      visits.sort((a, b) => new Date(b.visitDate) - new Date(a.visitDate));
      const customerIds = new Set(visits.map((v) => v.customer.id));
      const purchasedIds = new Set(
        visits.filter((v) => v.hasSales).map((v) => v.customer.id)
      );
      let dayRevenue = 0;
      for (const v of visits) {
        for (const s of v.sales) {
          dayRevenue += (s.soldPrice || 0) * (s.quantity || 1);
        }
      }
      return {
        dayKey,
        label: formatDayLabel(dayKey),
        totalVisits: visits.length,
        uniqueCustomersVisited: customerIds.size,
        customersPurchased: purchasedIds.size,
        customersViewedOnly: [...customerIds].filter((id) => !purchasedIds.has(id)).length,
        dayRevenue,
        visits,
      };
    })
    .sort((a, b) => b.dayKey.localeCompare(a.dayKey));
}

/**
 * Flatten visits + sales for owner dashboards (mock analytics).
 */
export function buildOwnerReport(state) {
  const customerById = Object.fromEntries(state.customers.map((c) => [c.id, c]));
  const staffById = Object.fromEntries(state.staff.map((s) => [s.id, s]));

  const salesRows = [];
  for (const visit of state.visits) {
    const customer = customerById[visit.customerId];
    for (const sale of visit.sales || []) {
      salesRows.push({
        saleId: sale.id,
        soldAt: sale.soldAt || visit.visitDate,
        productId: sale.productId,
        productTitle: sale.productTitle,
        sku: sale.sku,
        quantity: sale.quantity ?? 1,
        soldPrice: sale.soldPrice,
        staffId: sale.soldByStaffId,
        staffName: staffById[sale.soldByStaffId]?.name || sale.staffName || "—",
        staffCode: staffById[sale.soldByStaffId]?.staffCode || sale.staffCode || "—",
        customerId: visit.customerId,
        customerName: customer?.name || "—",
        customerPhone: customer?.phone || "",
        customerReg: customer?.registrationNumber || "",
      });
    }
  }

  salesRows.sort((a, b) => new Date(b.soldAt) - new Date(a.soldAt));

  const staffSales = state.staff
    .filter((s) => s.role === "staff")
    .map((s) => {
      const rows = salesRows.filter((r) => r.staffId === s.id);
      const units = rows.reduce((sum, r) => sum + (r.quantity || 1), 0);
      const revenue = rows.reduce((sum, r) => sum + (r.soldPrice || 0) * (r.quantity || 1), 0);
      return {
        staffId: s.id,
        name: s.name,
        staffCode: s.staffCode,
        saleCount: rows.length,
        units,
        revenue,
        rows,
      };
    });

  const customerPurchases = {};
  for (const row of salesRows) {
    if (!customerPurchases[row.customerId]) {
      customerPurchases[row.customerId] = {
        customerId: row.customerId,
        customerName: row.customerName,
        customerReg: row.customerReg,
        customerPhone: row.customerPhone,
        units: 0,
        revenue: 0,
        items: [],
      };
    }
    const bucket = customerPurchases[row.customerId];
    bucket.units += row.quantity || 1;
    bucket.revenue += (row.soldPrice || 0) * (row.quantity || 1);
    bucket.items.push(row);
  }

  const customersSorted = Object.values(customerPurchases).sort(
    (a, b) => b.revenue - a.revenue
  );

  const customersRecent = [...state.customers].sort(
    (a, b) => new Date(b.createdAt) - new Date(a.createdAt)
  );

  const productBuckets = {};
  for (const row of salesRows) {
    const key = row.productId || row.sku;
    if (!productBuckets[key]) {
      productBuckets[key] = {
        productId: row.productId,
        productTitle: row.productTitle,
        sku: row.sku,
        units: 0,
        revenue: 0,
        saleLines: 0,
        rows: [],
      };
    }
    const bucket = productBuckets[key];
    const qty = row.quantity || 1;
    bucket.units += qty;
    bucket.revenue += (row.soldPrice || 0) * qty;
    bucket.saleLines += 1;
    bucket.rows.push(row);
  }
  const productsSold = Object.values(productBuckets).sort((a, b) => b.revenue - a.revenue);

  const purchasedCustomerIds = new Set(salesRows.map((r) => r.customerId));
  const customersViewedOnly = state.customers
    .map((c) => {
      const visits = state.visits
        .filter((v) => v.customerId === c.id)
        .sort((a, b) => new Date(b.visitDate) - new Date(a.visitDate));
      if (visits.length === 0) return null;
      const everSold = visits.some((v) => (v.sales || []).length > 0);
      if (everSold || purchasedCustomerIds.has(c.id)) return null;
      return {
        customerId: c.id,
        customerName: c.name,
        customerReg: c.registrationNumber,
        customerPhone: c.phone,
        visitCount: visits.length,
        visits: visits.map((v) => ({
          visitId: v.id,
          visitDate: v.visitDate,
          outcome: v.outcome,
          staffName: staffById[v.assistingStaffId]?.name || "—",
          staffCode: staffById[v.assistingStaffId]?.staffCode || "—",
          customerThoughts: v.customerThoughts,
          enquiryNotes: v.enquiryNotes,
          interestedIn: v.interestedIn,
          productsViewed: v.productsViewed || [],
        })),
      };
    })
    .filter(Boolean);

  const floorStaff = state.staff.filter((s) => s.role === "staff");

  return {
    totalStaff: floorStaff.length,
    totalCustomers: state.customers.length,
    totalSales: salesRows.length,
    totalUnits: salesRows.reduce((s, r) => s + (r.quantity || 1), 0),
    totalRevenue: salesRows.reduce((s, r) => s + (r.soldPrice || 0) * (r.quantity || 1), 0),
    staffSales,
    salesRows,
    customersSorted,
    customersRecent,
    productsSold,
    customersViewedOnly,
    dailyDays: buildDailyBoutiqueDays(state),
  };
}

export function buildStaffSalesProfile(state, staffId) {
  const report = buildOwnerReport(state);
  const staff = (state.staff || []).find((item) => item.id === staffId);
  const rows = report.salesRows.filter((row) => row.staffId === staffId);
  const customers = {};
  for (const row of rows) {
    if (!customers[row.customerId]) {
      customers[row.customerId] = {
        customerId: row.customerId,
        customerName: row.customerName,
        customerReg: row.customerReg,
        customerPhone: row.customerPhone,
        units: 0,
        revenue: 0,
        items: [],
      };
    }
    const bucket = customers[row.customerId];
    bucket.units += row.quantity || 1;
    bucket.revenue += (row.soldPrice || 0) * (row.quantity || 1);
    bucket.items.push(row);
  }
  return {
    staff,
    saleCount: rows.length,
    units: rows.reduce((sum, row) => sum + (row.quantity || 1), 0),
    revenue: rows.reduce((sum, row) => sum + (row.soldPrice || 0) * (row.quantity || 1), 0),
    products: revenueByProductForStaff(rows),
    customers: Object.values(customers).sort((a, b) => b.revenue - a.revenue),
    rows,
  };
}

export function buildCustomerPurchaseProfile(state, customerId) {
  const report = buildOwnerReport(state);
  const customer = (state.customers || []).find((item) => item.id === customerId);
  const visits = (state.visits || [])
    .filter((visit) => visit.customerId === customerId)
    .sort((a, b) => new Date(b.visitDate) - new Date(a.visitDate));
  const purchases = report.salesRows.filter((row) => row.customerId === customerId);
  const interest = {};
  const addInterest = (key, label, weight) => {
    if (!key) return;
    if (!interest[key]) interest[key] = { key, label, score: 0 };
    interest[key].score += weight;
  };
  for (const visit of visits) {
    if (visit.interestedIn) addInterest(visit.interestedIn.toLowerCase(), visit.interestedIn, 3);
    for (const product of visit.productsViewed || []) {
      addInterest(product.id || product.sku, product.title || product.sku, 2);
    }
    for (const sale of visit.sales || []) {
      addInterest(sale.productId || sale.sku, sale.productTitle || sale.sku, 4);
    }
  }
  return {
    customer,
    visits,
    purchases,
    units: purchases.reduce((sum, row) => sum + (row.quantity || 1), 0),
    revenue: purchases.reduce((sum, row) => sum + (row.soldPrice || 0) * (row.quantity || 1), 0),
    mostInterested: Object.values(interest).sort((a, b) => b.score - a.score).slice(0, 5),
  };
}

export function revenueByProductForStaff(staffRows) {
  const map = {};
  for (const row of staffRows) {
    const key = row.productId || row.sku;
    if (!map[key]) {
      map[key] = {
        productTitle: row.productTitle,
        sku: row.sku,
        units: 0,
        revenue: 0,
      };
    }
    const qty = row.quantity || 1;
    map[key].units += qty;
    map[key].revenue += (row.soldPrice || 0) * qty;
  }
  return Object.values(map).sort((a, b) => b.revenue - a.revenue);
}