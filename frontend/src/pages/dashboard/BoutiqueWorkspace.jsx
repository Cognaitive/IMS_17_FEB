import { useContext, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import toast from "react-hot-toast";
import { AuthContext } from "../../context/AuthContext";
import { isStoreAdmin } from "../../utils/roles";
import BoutiqueBootstrap from "../../boutique/BoutiqueBootstrap";
import { useBoutiqueStore } from "../../boutique/useBoutiqueStore";
import {
  addSaleToVisit,
  addVisit,
  assignStaff,
  createCustomer,
  getStaff,
  listBrandCatalog,
  listProducts,
  listStaff,
  setBrandExpertStaff,
  transferCustomerToStaff,
  updateCustomerAddress,
} from "../../boutique/boutiqueStore";
import { buildCustomerPurchaseProfile, buildDailyBoutiqueDays, buildOwnerReport } from "../../boutique/ownerReport";
import { VISIT_OUTCOMES, formatVisitOutcome } from "../../boutique/visitOutcome";
import { customerLabel, formatInr, isWebsiteVisit, saleLabel, visitChannel, visitLabel } from "./imsPage";
import "./BoutiqueWorkspace.css";

const PAGE_SIZE = 40;
const TREE_CHILD_LIMIT = 30;

function matchesQuery(query, ...parts) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return parts.some((part) => String(part || "").toLowerCase().includes(q));
}

function staffCustomers(store, staffId) {
  const ids = new Set();
  for (const customer of store.customers || []) {
    if (customer.assignedStaffId === staffId || customer.createdByStaffId === staffId) ids.add(customer.id);
  }
  for (const visit of store.visits || []) {
    if (visit.assistingStaffId === staffId) ids.add(visit.customerId);
    for (const sale of visit.sales || []) {
      if (sale.soldByStaffId === staffId) ids.add(visit.customerId);
    }
  }
  return (store.customers || []).filter((customer) => ids.has(customer.id));
}

function productRecord(store, productId, sku) {
  return (store.products || []).find((product) => product.id === productId || product.sku === sku) || null;
}

function initials(name) {
  return String(name || "?")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join("");
}

function formatDay(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

function customerVisits(store, customerId) {
  return (store.visits || [])
    .filter((visit) => visit.customerId === customerId)
    .sort((a, b) => new Date(b.visitDate) - new Date(a.visitDate));
}

function customerSpend(store, customerId) {
  let spend = 0;
  let sales = 0;
  for (const visit of store.visits || []) {
    if (visit.customerId !== customerId) continue;
    for (const sale of visit.sales || []) {
      sales += 1;
      spend += (sale.soldPrice || 0) * (sale.quantity || 1);
    }
  }
  return { spend, sales };
}

function lastInterest(visits) {
  for (const visit of visits) {
    if (visit.interestedIn) return visit.interestedIn;
    if (visit.productsViewed?.[0]?.title) return visit.productsViewed[0].title;
  }
  return "—";
}

function customerStatus(visits) {
  if (visits.some((visit) => (visit.sales || []).length > 0 || visit.outcome === "purchased")) return "sold";
  if (visits.some((visit) => visit.outcome === "follow_up")) return "follow";
  return "visit";
}

function statusLabel(status) {
  if (status === "sold") return "Sold";
  if (status === "follow") return "Follow up";
  return "Visited";
}

function inDateRange(iso, from, to) {
  if (!from && !to) return true;
  const day = String(iso || "").slice(0, 10);
  if (!day) return false;
  if (from && day < from) return false;
  if (to && day > to) return false;
  return true;
}

function applyOverviewFilters(store, filters) {
  const active = Boolean(filters.from || filters.to || filters.outcome || filters.channel);
  if (!active) return store;
  const visits = (store.visits || []).filter((visit) => {
    if (!inDateRange(visit.visitDate, filters.from, filters.to)) return false;
    if (filters.outcome === "purchased" && !((visit.sales || []).length || visit.outcome === "purchased")) return false;
    if (filters.outcome && filters.outcome !== "purchased" && visit.outcome !== filters.outcome) return false;
    if (filters.channel === "website" && !isWebsiteVisit(visit)) return false;
    if (filters.channel === "boutique" && isWebsiteVisit(visit)) return false;
    return true;
  });
  const ids = new Set(visits.map((visit) => visit.customerId));
  return {
    ...store,
    visits,
    customers: (store.customers || []).filter((customer) => ids.has(customer.id)),
  };
}

function Avatar({ name, kind }) {
  return <span className={`bw-avatar ${kind || ""}`}>{initials(name)}</span>;
}

function Thumb({ product, size }) {
  if (product?.image) return <img className={size === "sm" ? "bw-thumb-sm" : "bw-thumb"} src={product.image} alt="" />;
  return <span className={`bw-avatar product ${size === "sm" ? "" : ""}`}>{initials(product?.brand || product?.sku || "P")}</span>;
}

export default function BoutiqueWorkspace({ view, onOpenProduct }) {
  const { user } = useContext(AuthContext);
  const store = useBoutiqueStore();
  const owner = isStoreAdmin(user);
  const [params, setParams] = useSearchParams();
  const customerId = params.get("customer") || "";
  const staffId = params.get("staff") || "";
  const panel = params.get("panel") || "overview";
  const pivot = params.get("pivot") || "staff";
  const item = params.get("item") || "";
  const record = params.get("record") || "";
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState({});
  const [filters, setFilters] = useState({ from: "", to: "", outcome: "", channel: "" });
  const [loading, setLoading] = useState(!store.imsLiveSyncedAt);

  useEffect(() => {
    if (store.imsLiveSyncedAt) {
      setLoading(false);
      return undefined;
    }
    const timer = window.setTimeout(() => setLoading(false), 8000);
    return () => window.clearTimeout(timer);
  }, [store.imsLiveSyncedAt]);

  const loggedInStaff = useMemo(() => {
    const email = String(user?.email || "").toLowerCase();
    return listStaff().find((staff) => staff.email === email) || null;
  }, [user, store]);

  const setViewParams = (next) => {
    const merged = new URLSearchParams(params);
    Object.entries(next).forEach(([key, value]) => {
      if (value) merged.set(key, value);
      else merged.delete(key);
    });
    setParams(merged, { replace: true });
  };

  if (loading) {
    return (
      <div className="boutique-workspace">
        <BoutiqueBootstrap />
        <div className="bw-empty">Loading boutique records…</div>
      </div>
    );
  }

  const showFullRecord = Boolean(customerId) && (!owner || view === "customers" || record === "1");

  return (
    <div className="boutique-workspace">
      <BoutiqueBootstrap />
      {showFullRecord ? (
        <CustomerDetail
          customerId={customerId}
          owner={owner}
          staff={loggedInStaff}
          store={store}
          onBack={() => setViewParams({ customer: owner && record === "1" ? customerId : "", record: "" })}
          onOpenCustomer={(id) => setViewParams({ customer: id, record: owner ? "1" : "" })}
          onOpenStaff={(id) => setViewParams({ customer: "", record: "", staff: id, pivot: "staff", panel: "overview" })}
          onOpenProduct={onOpenProduct}
        />
      ) : owner && view === "boutique" ? (
        <OwnerBoutique
          store={store}
          query={query}
          setQuery={setQuery}
          page={page}
          setPage={setPage}
          pivot={pivot}
          panel={panel}
          staffId={staffId}
          item={item}
          customerId={customerId}
          expanded={expanded}
          setExpanded={setExpanded}
          filters={filters}
          setFilters={setFilters}
          setViewParams={setViewParams}
          onOpenProduct={onOpenProduct}
        />
      ) : (
        <StaffCustomers
          store={store}
          staff={loggedInStaff}
          query={query}
          setQuery={setQuery}
          page={page}
          setPage={setPage}
          onOpenCustomer={(id) => setViewParams({ customer: id })}
        />
      )}
    </div>
  );
}

function StaffCustomers({ store, staff, query, setQuery, page, setPage, onOpenCustomer }) {
  const [showNew, setShowNew] = useState(false);
  const [form, setForm] = useState({ name: "", phone: "", email: "", address: "" });
  const customers = useMemo(() => {
    const source = staff ? staffCustomers(store, staff.id) : store.customers || [];
    return source
      .filter((customer) => matchesQuery(query, customer.name, customer.phone, customer.registrationNumber, customer.email))
      .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  }, [store, staff, query]);
  const pages = Math.max(1, Math.ceil(customers.length / PAGE_SIZE));
  const shown = customers.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const summary = useMemo(() => {
    let visits = 0;
    let sales = 0;
    let revenue = 0;
    for (const customer of customers) {
      const rows = customerVisits(store, customer.id);
      visits += rows.length;
      const spend = customerSpend(store, customer.id);
      sales += spend.sales;
      revenue += spend.spend;
    }
    return { customers: customers.length, visits, sales, revenue };
  }, [customers, store]);

  return (
    <>
      <div className="bw-pagehead">
        <div>
          <h1>Customers</h1>
          <p>{staff ? `${staff.name} · ${staff.staffCode}` : "Assigned customers"}</p>
        </div>
        <button type="button" className="bw-btn" onClick={() => setShowNew((value) => !value)}>
          New customer
        </button>
      </div>
      <div className="bw-stats">
        <div><span>Customers</span><strong>{summary.customers}</strong></div>
        <div><span>Visits</span><strong>{summary.visits}</strong></div>
        <div><span>Sales</span><strong>{summary.sales}</strong></div>
        <div><span>Spend</span><strong>{formatInr(summary.revenue)}</strong></div>
      </div>
      <div className="bw-toolbar">
        <input
          className="bw-input bw-search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(1);
          }}
          placeholder="Search name, phone, or registration"
        />
      </div>
      {showNew && (
        <form
          className="bw-card bw-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!form.name.trim() || !form.phone.trim()) {
              toast.error("Name and phone are required");
              return;
            }
            const customer = createCustomer({
              ...form,
              createdByStaffId: staff?.id,
              assignedStaffId: staff?.id,
            });
            toast.success(`Registered ${customer.registrationNumber}`);
            setShowNew(false);
            onOpenCustomer(customer.id);
          }}
        >
          <input className="bw-input" placeholder="Full name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
          <input className="bw-input" placeholder="Mobile" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} required />
          <input className="bw-input" placeholder="Email (optional)" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          <input className="bw-input" placeholder="Address (optional)" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
          <button type="submit" className="bw-btn">Save customer</button>
        </form>
      )}
      <div className="bw-card">
        <div className="bw-card-head">
          <h2>Customer directory</h2>
          <span className="bw-muted">{customerLabel(customers.length)}</span>
        </div>
        {shown.length === 0 ? (
          <p className="bw-muted">{query.trim() ? "No matching customers." : "No customers assigned yet."}</p>
        ) : (
          <table className="bw-table">
            <thead>
              <tr>
                <th>Customer</th>
                <th>Phone</th>
                <th>Last visit</th>
                <th>Interest</th>
                <th>Status</th>
                <th>Spend</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((customer) => {
                const visits = customerVisits(store, customer.id);
                const spend = customerSpend(store, customer.id);
                const status = customerStatus(visits);
                return (
                  <tr key={customer.id}>
                    <td>
                      <div className="bw-person">
                        <Avatar name={customer.name} kind={customer.isOldCustomer ? "website" : ""} />
                        <div>
                          <button type="button" className="bw-link" onClick={() => onOpenCustomer(customer.id)}>{customer.name}</button>
                          <div className="bw-muted">{customer.isOldCustomer ? "Website customer" : customer.registrationNumber}</div>
                        </div>
                      </div>
                    </td>
                    <td>{customer.phone || "—"}</td>
                    <td>{formatDay(visits[0]?.visitDate)}</td>
                    <td>{lastInterest(visits)}</td>
                    <td><span className={`bw-badge ${status}`}>{statusLabel(status)}</span></td>
                    <td>{formatInr(spend.spend)}</td>
                    <td>
                      <div className="bw-actions">
                        <button type="button" className="bw-btn secondary small" onClick={() => onOpenCustomer(customer.id)}>Open</button>
                        <button type="button" className="bw-btn small" onClick={() => onOpenCustomer(customer.id)}>Log visit</button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {pages > 1 && (
          <div className="bw-pager">
            <button type="button" className="bw-btn secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
            <span>Page {page} of {pages}</span>
            <button type="button" className="bw-btn secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        )}
      </div>
    </>
  );
}

function OwnerBoutique({
  store,
  query,
  setQuery,
  page,
  setPage,
  pivot,
  panel,
  staffId,
  item,
  customerId,
  expanded,
  setExpanded,
  filters,
  setFilters,
  setViewParams,
  onOpenProduct,
}) {
  const scoped = useMemo(() => applyOverviewFilters(store, filters), [store, filters]);
  const report = useMemo(() => buildOwnerReport(scoped), [scoped]);
  const floorStaff = (store.staff || []).filter((staff) => staff.role === "staff");

  return (
    <>
      <div className="bw-pagehead">
        <div>
          <h1>Boutique</h1>
          <p>{customerLabel(report.totalCustomers)} · {saleLabel(report.totalSales)}</p>
        </div>
      </div>
      <div className="bw-stats">
        <button type="button" onClick={() => setViewParams({ panel: "staff", staff: "", customer: "", item: "" })}>
          <span>Total staff</span><strong>{report.totalStaff}</strong>
        </button>
        <button type="button" onClick={() => setViewParams({ panel: "overview", pivot: "customer", staff: "", item: "" })}>
          <span>Total customers</span><strong>{report.totalCustomers}</strong>
        </button>
        <button type="button" onClick={() => setViewParams({ panel: "overview", pivot: "product", staff: "", item: "" })}>
          <span>Products sold</span><strong>{report.totalUnits}</strong>
        </button>
        <div>
          <span>Boutique revenue</span><strong>{formatInr(report.totalRevenue)}</strong>
        </div>
      </div>
      <div className="bw-section-nav">
        {[
          ["overview", "Overview"],
          ["daily", "Daily log"],
          ["assignments", "Assignments"],
          ["specialists", "Product specialists"],
          ["staff", "Staff"],
        ].map(([id, label]) => (
          <button key={id} type="button" className={panel === id ? "active" : ""} onClick={() => setViewParams({ panel: id, customer: "", record: "" })}>
            {label}
          </button>
        ))}
      </div>

      {panel === "overview" && (
        <OwnerTree
          store={scoped}
          fullStore={store}
          report={report}
          query={query}
          setQuery={setQuery}
          page={page}
          setPage={setPage}
          pivot={pivot}
          staffId={staffId}
          item={item}
          customerId={customerId}
          expanded={expanded}
          setExpanded={setExpanded}
          filters={filters}
          setFilters={setFilters}
          setViewParams={setViewParams}
          onOpenProduct={onOpenProduct}
        />
      )}
      {panel === "daily" && <DailyLog store={store} setViewParams={setViewParams} />}
      {panel === "assignments" && <Assignments store={store} floorStaff={floorStaff} />}
      {panel === "specialists" && <Specialists store={store} floorStaff={floorStaff} />}
      {panel === "staff" && <StaffPanel report={buildOwnerReport(store)} setViewParams={setViewParams} />}
    </>
  );
}

function OwnerTree({
  store,
  fullStore,
  report,
  query,
  setQuery,
  page,
  setPage,
  pivot,
  staffId,
  item,
  customerId,
  expanded,
  setExpanded,
  filters,
  setFilters,
  setViewParams,
  onOpenProduct,
}) {
  const staffGroups = useMemo(() => {
    const website = {
      id: "website",
      name: "Website",
      staffCode: "WEB",
      customers: (store.customers || []).filter((customer) => customer.isOldCustomer),
    };
    const groups = (store.staff || [])
      .filter((staff) => staff.role === "staff")
      .map((staff) => ({
        ...staff,
        customers: staffCustomers(store, staff.id).filter((customer) => !customer.isOldCustomer),
      }));
    return [website, ...groups]
      .map((group) => {
        if (matchesQuery(query, group.name, group.staffCode)) return group;
        return {
          ...group,
          customers: group.customers.filter((customer) =>
            matchesQuery(
              query,
              customer.name,
              customer.phone,
              customer.registrationNumber,
              ...(store.visits || []).filter((visit) => visit.customerId === customer.id).map((visit) => visit.orderNumber)
            )
          ),
        };
      })
      .filter((group) => group.customers.length > 0 || matchesQuery(query, group.name, group.staffCode));
  }, [store, query]);

  useEffect(() => {
    if (Object.keys(expanded).length > 0) return;
    const next = {};
    const first = staffGroups.find((group) => group.customers.length > 0) || staffGroups[0];
    if (first) next[first.id] = true;
    if (staffId) next[staffId] = true;
    if (customerId) {
      const selected = staffGroups.find((group) => group.customers.some((customer) => customer.id === customerId));
      if (selected) next[selected.id] = true;
    }
    setExpanded(next);
  }, [staffGroups, expanded, staffId, customerId, setExpanded]);

  useEffect(() => {
    if (!customerId) return;
    const customer = (store.customers || []).find((row) => row.id === customerId);
    if (!customer) return;
    const groupId = customer.isOldCustomer ? "website" : customer.assignedStaffId;
    if (!groupId) return;
    setExpanded((prev) => (prev[groupId] ? prev : { ...prev, [groupId]: true }));
  }, [customerId, store, setExpanded]);

  const customerRows = useMemo(() => {
    return (store.customers || [])
      .filter((customer) =>
        matchesQuery(
          query,
          customer.name,
          customer.phone,
          customer.registrationNumber,
          customer.email,
          ...(store.visits || []).filter((visit) => visit.customerId === customer.id).map((visit) => visit.orderNumber)
        )
      )
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }, [store, query]);

  const productRows = useMemo(() => {
    return (report.productsSold || []).filter((row) => matchesQuery(query, row.productTitle, row.sku));
  }, [report, query]);

  const rows = pivot === "customer" ? customerRows : pivot === "product" ? productRows : staffGroups;
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const shown = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const toggle = (id) => setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));

  return (
    <>
      <div className="bw-toolbar">
        <div className="bw-segment">
          {[
            ["staff", "By staff"],
            ["customer", "By customer"],
            ["product", "By product"],
          ].map(([id, label]) => (
            <button key={id} type="button" className={pivot === id ? "active" : ""} onClick={() => { setViewParams({ pivot: id, staff: "", item: "", customer: "" }); setPage(1); }}>
              {label}
            </button>
          ))}
        </div>
        <input
          className="bw-input bw-search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(1);
          }}
          placeholder="Search staff, customer, SKU, or order"
        />
        <label className="bw-filter">
          <span>From</span>
          <input type="date" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} />
        </label>
        <label className="bw-filter">
          <span>To</span>
          <input type="date" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} />
        </label>
        <label className="bw-filter">
          <span>Outcome</span>
          <select value={filters.outcome} onChange={(e) => setFilters({ ...filters, outcome: e.target.value })}>
            <option value="">All outcomes</option>
            {VISIT_OUTCOMES.map((item) => (
              <option key={item.value} value={item.value}>{item.label}</option>
            ))}
          </select>
        </label>
        <label className="bw-filter">
          <span>Channel</span>
          <select value={filters.channel} onChange={(e) => setFilters({ ...filters, channel: e.target.value })}>
            <option value="">All channels</option>
            <option value="boutique">Boutique</option>
            <option value="website">Website</option>
          </select>
        </label>
      </div>
      <div className="bw-split">
        <div className="bw-card">
          {shown.length === 0 ? (
            <p className="bw-muted">No matching records.</p>
          ) : pivot === "staff" ? (
            <ul className="bw-tree">
              {shown.map((group) => {
                const sales = group.id === "website"
                  ? (store.visits || []).filter((visit) => isWebsiteVisit(visit)).reduce((sum, visit) => sum + (visit.sales || []).length, 0)
                  : (report.staffSales.find((row) => row.staffId === group.id)?.saleCount || 0);
                const revenue = group.id === "website"
                  ? (store.visits || []).filter((visit) => isWebsiteVisit(visit)).reduce((sum, visit) => sum + (visit.sales || []).reduce((inner, sale) => inner + (sale.soldPrice || 0) * (sale.quantity || 1), 0), 0)
                  : (report.staffSales.find((row) => row.staffId === group.id)?.revenue || 0);
                const open = Boolean(expanded[group.id]);
                return (
                  <li key={group.id}>
                    <button
                      type="button"
                      className={`bw-tree-row ${staffId === group.id && !customerId ? "selected" : ""}`}
                      onClick={() => {
                        toggle(group.id);
                        setViewParams({ staff: group.id, pivot: "staff", item: "", customer: "" });
                      }}
                    >
                      <span className={`bw-chevron ${open ? "open" : ""}`} />
                      <Avatar name={group.name} kind={group.id === "website" ? "website" : ""} />
                      <span className="bw-node-main">
                        <strong>{group.name}</strong>
                        <span>{group.staffCode} · {customerLabel(group.customers.length)}</span>
                      </span>
                      <span className="bw-node-meta">
                        {saleLabel(sales)}
                        <em>{formatInr(revenue)}</em>
                      </span>
                    </button>
                    {open && (
                      <ul>
                        {group.customers.slice(0, TREE_CHILD_LIMIT).map((customer) => {
                          const visits = customerVisits(store, customer.id);
                          const spend = customerSpend(store, customer.id);
                          return (
                            <li key={customer.id}>
                              <button
                                type="button"
                                className={`bw-tree-row ${customerId === customer.id ? "selected" : ""}`}
                                onClick={() => setViewParams({ customer: customer.id, staff: group.id, item: "" })}
                              >
                                <Avatar name={customer.name} kind={customer.isOldCustomer ? "website" : ""} />
                                <span className="bw-node-main">
                                  <strong>{customer.name}</strong>
                                  <span>{customer.isOldCustomer ? "Website customer" : customer.registrationNumber} · {visitLabel(visits.length)}</span>
                                </span>
                                <span className="bw-node-meta">
                                  {saleLabel(spend.sales)} · {formatInr(spend.spend)}
                                  <em>Last visit {formatDay(visits[0]?.visitDate)}</em>
                                </span>
                              </button>
                            </li>
                          );
                        })}
                        {group.customers.length > TREE_CHILD_LIMIT && (
                          <li className="bw-muted">Showing {TREE_CHILD_LIMIT} of {group.customers.length}. Search to narrow the list.</li>
                        )}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : pivot === "customer" ? (
            <ul className="bw-tree">
              {shown.map((customer) => {
                const visits = customerVisits(store, customer.id);
                const spend = customerSpend(store, customer.id);
                return (
                  <li key={customer.id}>
                    <button type="button" className={`bw-tree-row ${customerId === customer.id ? "selected" : ""}`} onClick={() => setViewParams({ customer: customer.id, item: "" })}>
                      <span className="bw-chevron" />
                      <Avatar name={customer.name} kind={customer.isOldCustomer ? "website" : ""} />
                      <span className="bw-node-main">
                        <strong>{customer.name}</strong>
                        <span>{customer.isOldCustomer ? "Website customer" : customer.registrationNumber} · {getStaff(customer.assignedStaffId)?.name || (customer.isOldCustomer ? "Website" : "Unassigned")}</span>
                      </span>
                      <span className="bw-node-meta">
                        {saleLabel(spend.sales)} · {formatInr(spend.spend)}
                        <em>Last visit {formatDay(visits[0]?.visitDate)}</em>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <ul className="bw-tree">
              {shown.map((row) => {
                const product = productRecord(fullStore, row.productId, row.sku);
                return (
                  <li key={row.productId || row.sku}>
                    <button type="button" className={`bw-tree-row ${item === (row.productId || row.sku) ? "selected" : ""}`} onClick={() => setViewParams({ item: row.productId || row.sku, staff: "", customer: "" })}>
                      <span className="bw-chevron" />
                      <Thumb product={product || { sku: row.sku, brand: row.productTitle }} size="sm" />
                      <span className="bw-node-main">
                        <strong>{row.productTitle || row.sku}</strong>
                        <span>{row.sku}</span>
                      </span>
                      <span className="bw-node-meta">
                        {saleLabel(row.saleLines)}
                        <em>{formatInr(row.revenue)}</em>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {pages > 1 && (
            <div className="bw-pager">
              <button type="button" className="bw-btn secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
              <span>Page {page} of {pages}</span>
              <button type="button" className="bw-btn secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
            </div>
          )}
        </div>
        <aside className="bw-card">
          {customerId ? (
            <CustomerPanel store={fullStore} customerId={customerId} setViewParams={setViewParams} onOpenProduct={onOpenProduct} />
          ) : item ? (
            <ProductPanel store={fullStore} report={report} item={item} setViewParams={setViewParams} onOpenProduct={onOpenProduct} />
          ) : staffId === "website" ? (
            <WebsitePanel store={fullStore} setViewParams={setViewParams} onOpenProduct={onOpenProduct} />
          ) : staffId ? (
            <StaffDetail staffId={staffId} report={buildOwnerReport(fullStore)} store={fullStore} setViewParams={setViewParams} onOpenProduct={onOpenProduct} />
          ) : (
            <OverviewPanel report={buildOwnerReport(fullStore)} store={fullStore} setViewParams={setViewParams} onOpenProduct={onOpenProduct} />
          )}
        </aside>
      </div>
    </>
  );
}

function OverviewPanel({ report, store, setViewParams, onOpenProduct }) {
  return (
    <>
      <div className="bw-panel-head">
        <div>
          <h2>Floor overview</h2>
          <p className="bw-muted">Select a staff member, customer, or product.</p>
        </div>
      </div>
      <div className="bw-panel-stats">
        <div><span>Sales</span><strong>{report.totalSales}</strong></div>
        <div><span>Units</span><strong>{report.totalUnits}</strong></div>
        <div><span>Revenue</span><strong>{formatInr(report.totalRevenue)}</strong></div>
      </div>
      <div className="bw-panel-section">
        <h3>Staff sales</h3>
        <ul className="bw-related">
          {report.staffSales.map((row) => (
            <li key={row.staffId} className="plain">
              <button type="button" className="bw-link" onClick={() => setViewParams({ staff: row.staffId, pivot: "staff" })}>
                {row.name}
                <div className="bw-muted">{row.staffCode}</div>
              </button>
              <span>{saleLabel(row.saleCount)} · {formatInr(row.revenue)}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="bw-panel-section">
        <h3>Website sales</h3>
        <WebsiteSales store={store} setViewParams={setViewParams} onOpenProduct={onOpenProduct} />
      </div>
    </>
  );
}

function WebsitePanel({ store, setViewParams, onOpenProduct }) {
  const customers = (store.customers || []).filter((customer) => customer.isOldCustomer);
  return (
    <>
      <button type="button" className="bw-link bw-back" onClick={() => setViewParams({ staff: "" })}>← Back to overview</button>
      <div className="bw-panel-head">
        <Avatar name="Website" kind="website" />
        <div>
          <h2>Website</h2>
          <p className="bw-muted">{customerLabel(customers.length)}</p>
        </div>
      </div>
      <WebsiteSales store={store} setViewParams={setViewParams} onOpenProduct={onOpenProduct} />
    </>
  );
}

function WebsiteSales({ store, setViewParams, onOpenProduct }) {
  const rows = [];
  for (const visit of store.visits || []) {
    if (!isWebsiteVisit(visit)) continue;
    const customer = (store.customers || []).find((item) => item.id === visit.customerId);
    for (const sale of visit.sales || []) {
      rows.push({ visit, customer, sale });
    }
  }
  if (rows.length === 0) return <p className="bw-muted">No website orders imported yet.</p>;
  return (
    <ul className="bw-related">
      {rows.slice(0, 20).map(({ visit, customer, sale }) => {
        const product = productRecord(store, sale.productId, sale.sku);
        return (
          <li key={sale.id}>
            <Thumb product={product} size="sm" />
            <div>
              <button type="button" className="bw-link" onClick={() => customer && setViewParams({ customer: customer.id, item: "" })}>
                {customer?.name || "Website customer"}
              </button>
              <div className="bw-muted">
                Order {visit.orderNumber || sale.orderNumber || "—"} · {sale.productTitle || sale.sku}
              </div>
            </div>
            <div>
              <div>{formatInr(sale.soldPrice)}</div>
              <button type="button" className="bw-link" onClick={() => onOpenProduct(sale.productId)}>Open</button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function ProductPanel({ store, report, item, setViewParams, onOpenProduct }) {
  const row = (report.productsSold || []).find((entry) => entry.productId === item || entry.sku === item);
  const product = productRecord(store, item, item);
  if (!row && !product) return <p className="bw-muted">Product not found.</p>;
  const title = row?.productTitle || product?.title || item;
  const sku = row?.sku || product?.sku || "";
  return (
    <>
      <button type="button" className="bw-link bw-back" onClick={() => setViewParams({ item: "" })}>← Back to overview</button>
      <div className="bw-panel-head">
        <Thumb product={product} />
        <div>
          <h2>{title}</h2>
          <p className="bw-muted">{sku}{product ? ` · Stock ${product.inventory}` : ""}</p>
        </div>
      </div>
      <div className="bw-panel-stats">
        <div><span>Sales</span><strong>{row?.saleLines || 0}</strong></div>
        <div><span>Units</span><strong>{row?.units || 0}</strong></div>
        <div><span>Revenue</span><strong>{formatInr(row?.revenue || 0)}</strong></div>
      </div>
      {product?.id && (
        <button type="button" className="bw-btn" onClick={() => onOpenProduct(product.id)}>Open in inventory</button>
      )}
      <div className="bw-panel-section">
        <h3>Related sales</h3>
        {!row || row.rows.length === 0 ? (
          <p className="bw-muted">No boutique or website sales for this watch yet.</p>
        ) : (
          <ul className="bw-related">
            {row.rows.map((sale) => (
              <li key={sale.saleId} className="plain">
                <button type="button" className="bw-link" onClick={() => setViewParams({ customer: sale.customerId, item: "" })}>
                  {sale.customerName}
                  <div className="bw-muted">{sale.staffName} · {formatDay(sale.soldAt)}</div>
                </button>
                <span>{formatInr(sale.soldPrice)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

function StaffDetail({ staffId, report, store, setViewParams, onOpenProduct }) {
  const row = report.staffSales.find((item) => item.staffId === staffId);
  const staff = (store.staff || []).find((item) => item.id === staffId);
  if (!row || !staff) return <p className="bw-muted">Staff member not found.</p>;
  const customers = staffCustomers(store, staffId).filter((customer) => !customer.isOldCustomer);
  return (
    <>
      <button type="button" className="bw-link bw-back" onClick={() => setViewParams({ staff: "" })}>← Back to overview</button>
      <div className="bw-panel-head">
        <Avatar name={staff.name} />
        <div>
          <h2>{staff.name}</h2>
          <p className="bw-muted">{staff.staffCode}</p>
        </div>
      </div>
      <div className="bw-panel-stats">
        <div><span>Customers</span><strong>{customers.length}</strong></div>
        <div><span>Sales</span><strong>{row.saleCount}</strong></div>
        <div><span>Revenue</span><strong>{formatInr(row.revenue)}</strong></div>
      </div>
      <div className="bw-panel-section">
        <h3>Recent sales</h3>
        {row.rows.length === 0 ? (
          <p className="bw-muted">No boutique sales yet.</p>
        ) : (
          <ul className="bw-related">
            {row.rows.map((sale) => {
              const product = productRecord(store, sale.productId, sale.sku);
              return (
                <li key={sale.saleId}>
                  <Thumb product={product} size="sm" />
                  <div>
                    <button type="button" className="bw-link" onClick={() => setViewParams({ customer: sale.customerId })}>
                      {sale.customerName}
                    </button>
                    <div className="bw-muted">{sale.productTitle || sale.sku} · {formatDay(sale.soldAt)}</div>
                  </div>
                  <div>
                    <div>{formatInr(sale.soldPrice)}</div>
                    <button type="button" className="bw-link" onClick={() => onOpenProduct(sale.productId)}>Open</button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}

function CustomerPanel({ store, customerId, setViewParams, onOpenProduct }) {
  const customer = (store.customers || []).find((item) => item.id === customerId);
  const profile = useMemo(() => buildCustomerPurchaseProfile(store, customerId), [store, customerId]);
  if (!customer) return <p className="bw-muted">Customer not found.</p>;
  const visits = profile.visits;
  const status = customerStatus(visits);
  return (
    <>
      <button type="button" className="bw-link bw-back" onClick={() => setViewParams({ customer: "" })}>← Back</button>
      <div className="bw-panel-head">
        <Avatar name={customer.name} kind={customer.isOldCustomer ? "website" : ""} />
        <div>
          <h2>{customer.name}</h2>
          <p className="bw-muted">
            {customer.isOldCustomer ? "Website customer" : customer.registrationNumber}
            {" · "}
            {customer.phone || "No phone"}
          </p>
        </div>
      </div>
      <div className="bw-actions" style={{ marginBottom: "0.9rem" }}>
        <span className={`bw-badge ${status}`}>{statusLabel(status)}</span>
        <span className={`bw-badge ${customer.isOldCustomer ? "website" : "boutique"}`}>{customer.isOldCustomer ? "Website" : "Boutique"}</span>
      </div>
      <div className="bw-panel-stats">
        <div><span>Visits</span><strong>{visits.length}</strong></div>
        <div><span>Sales</span><strong>{profile.purchases.length}</strong></div>
        <div><span>Spend</span><strong>{formatInr(profile.revenue)}</strong></div>
      </div>
      <div className="bw-actions" style={{ marginBottom: "0.4rem" }}>
        <button type="button" className="bw-btn" onClick={() => setViewParams({ customer: customer.id, record: "1" })}>Log visit</button>
        {customer.assignedStaffId && (
          <button type="button" className="bw-btn secondary" onClick={() => setViewParams({ customer: "", staff: customer.assignedStaffId, pivot: "staff" })}>
            {getStaff(customer.assignedStaffId)?.name || "Staff"}
          </button>
        )}
      </div>
      <div className="bw-panel-section">
        <h3>Purchases</h3>
        {profile.purchases.length === 0 ? (
          <p className="bw-muted">No purchases yet.</p>
        ) : (
          <ul className="bw-related">
            {profile.purchases.map((sale) => {
              const visit = visits.find((item) => (item.sales || []).some((row) => row.id === sale.saleId));
              const product = productRecord(store, sale.productId, sale.sku);
              return (
                <li key={sale.saleId}>
                  <Thumb product={product} size="sm" />
                  <div>
                    <button type="button" className="bw-link" onClick={() => onOpenProduct(sale.productId)}>{sale.productTitle || sale.sku}</button>
                    <div className="bw-muted">
                      {visitChannel(visit)}
                      {visit?.orderNumber ? ` · ${visit.orderNumber}` : ""}
                      {" · "}
                      {formatDay(sale.soldAt)}
                    </div>
                  </div>
                  <span>{formatInr(sale.soldPrice)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div className="bw-panel-section">
        <h3>Visit history</h3>
        {visits.length === 0 ? (
          <p className="bw-muted">No visits yet.</p>
        ) : (
          <ul className="bw-related">
            {visits.map((visit) => {
              const viewed = visit.productsViewed?.[0];
              const product = productRecord(store, viewed?.id, viewed?.sku);
              return (
                <li key={visit.id}>
                  <Thumb product={product || { sku: viewed?.sku, brand: viewed?.title }} size="sm" />
                  <div>
                    <strong>{formatDay(visit.visitDate)}</strong>
                    <div className="bw-muted">
                      {viewed?.title || viewed?.sku || "No product noted"}
                      {" · "}
                      {visitChannel(visit)}
                      {visit.orderNumber ? ` · ${visit.orderNumber}` : ""}
                      {" · "}
                      {getStaff(visit.assistingStaffId)?.name || (isWebsiteVisit(visit) ? "Website" : "Staff")}
                    </div>
                  </div>
                  <span className={`bw-badge ${visit.outcome === "purchased" ? "sold" : visit.outcome === "follow_up" ? "follow" : "visit"}`}>
                    {formatVisitOutcome(visit.outcome)}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}

function StaffPanel({ report, setViewParams }) {
  return (
    <div className="bw-card">
      <div className="bw-card-head">
        <h2>Staff</h2>
        <span className="bw-muted">{report.staffSales.length} on the floor</span>
      </div>
      {report.staffSales.length === 0 ? (
        <p className="bw-muted">No staff accounts are available yet.</p>
      ) : (
        <table className="bw-table">
          <thead><tr><th>Staff</th><th>Sales</th><th>Units</th><th>Revenue</th></tr></thead>
          <tbody>
            {report.staffSales.map((row) => (
              <tr key={row.staffId}>
                <td>
                  <div className="bw-person">
                    <Avatar name={row.name} />
                    <div>
                      <button type="button" className="bw-link" onClick={() => setViewParams({ panel: "overview", staff: row.staffId, pivot: "staff" })}>
                        {row.name}
                      </button>
                      <div className="bw-muted">{row.staffCode}</div>
                    </div>
                  </div>
                </td>
                <td>{row.saleCount}</td>
                <td>{row.units}</td>
                <td>{formatInr(row.revenue)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function DailyLog({ store, setViewParams }) {
  const days = useMemo(() => buildDailyBoutiqueDays(store), [store]);
  return (
    <div className="bw-card">
      <div className="bw-card-head">
        <h2>Daily boutique log</h2>
      </div>
      {days.length === 0 ? (
        <p className="bw-muted">No visits logged yet.</p>
      ) : (
        days.map((day) => (
          <div key={day.dayKey} className="bw-day">
            <div className="bw-day-head">
              <strong>{day.label}</strong>
              <span className="bw-muted">
                {day.uniqueCustomersVisited} visited · {day.customersPurchased} bought · {formatInr(day.dayRevenue)}
              </span>
            </div>
            <ul className="bw-related">
              {day.visits.map((visit) => {
                const raw = (store.visits || []).find((row) => row.id === visit.visitId);
                return (
                  <li key={visit.visitId} className="plain">
                    <div className="bw-person">
                      <Avatar name={visit.customer.name} kind={isWebsiteVisit(raw) ? "website" : ""} />
                      <div>
                        <button type="button" className="bw-link" onClick={() => setViewParams({ customer: visit.customer.id, panel: "overview" })}>
                          {visit.customer.name}
                        </button>
                        <div className="bw-muted">{isWebsiteVisit(raw) ? "Website" : visit.staffName}</div>
                      </div>
                    </div>
                    <span className={`bw-badge ${visit.outcome === "purchased" || visit.hasSales ? "sold" : visit.outcome === "follow_up" ? "follow" : "visit"}`}>
                      {visit.outcome === "purchased" || visit.hasSales ? "Bought" : visit.outcome === "follow_up" ? "Follow up" : "View only"}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        ))
      )}
    </div>
  );
}

function Assignments({ store, floorStaff }) {
  const [query, setQuery] = useState("");
  const customers = (store.customers || []).filter((customer) =>
    matchesQuery(query, customer.name, customer.phone, customer.registrationNumber)
  );
  return (
    <div className="bw-card">
      <div className="bw-card-head">
        <h2>Assignments</h2>
      </div>
      <div className="bw-toolbar">
        <input className="bw-input bw-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search customer name, phone, or registration" />
      </div>
      {customers.length === 0 ? (
        <p className="bw-muted">No matching customers.</p>
      ) : (
        <table className="bw-table">
          <thead><tr><th>Customer</th><th>Assigned staff</th></tr></thead>
          <tbody>
            {customers.slice(0, 80).map((customer) => (
              <tr key={customer.id}>
                <td>
                  <div className="bw-person">
                    <Avatar name={customer.name} kind={customer.isOldCustomer ? "website" : ""} />
                    <div>
                      {customer.name}
                      <div className="bw-muted">{customer.isOldCustomer ? "Website customer" : customer.registrationNumber}</div>
                    </div>
                  </div>
                </td>
                <td>
                  <select
                    value={customer.assignedStaffId || ""}
                    onChange={(e) => {
                      assignStaff(customer.id, e.target.value || null);
                      toast.success("Assignment updated");
                    }}
                  >
                    <option value="">Unassigned</option>
                    {floorStaff.map((staff) => (
                      <option key={staff.id} value={staff.id}>{staff.name}</option>
                    ))}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Specialists({ store, floorStaff }) {
  const brands = listBrandCatalog();
  return (
    <div className="bw-card">
      <div className="bw-card-head">
        <h2>Product specialists</h2>
      </div>
      {brands.length === 0 ? (
        <p className="bw-muted">No brands in the catalog yet.</p>
      ) : (
        <table className="bw-table">
          <thead><tr><th>Brand</th><th>Models</th><th>Recommended staff</th></tr></thead>
          <tbody>
            {brands.map(({ brand, modelCount }) => (
              <tr key={brand}>
                <td>{brand}</td>
                <td>{modelCount}</td>
                <td>
                  <select
                    value={store.brandExperts?.[brand] || ""}
                    onChange={(e) => {
                      setBrandExpertStaff(brand, e.target.value || null);
                      toast.success("Specialist updated");
                    }}
                  >
                    <option value="">None</option>
                    {floorStaff.map((staff) => (
                      <option key={staff.id} value={staff.id}>{staff.name}</option>
                    ))}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function CustomerDetail({ customerId, owner, staff, store, onBack, onOpenStaff, onOpenProduct }) {
  const customer = (store.customers || []).find((item) => item.id === customerId);
  const profile = useMemo(() => buildCustomerPurchaseProfile(store, customerId), [store, customerId]);
  const products = useMemo(() => listProducts(), [store]);
  const floorStaff = useMemo(() => listStaff().filter((item) => item.role === "staff"), [store]);
  const [address, setAddress] = useState(customer?.address || "");
  const [productQuery, setProductQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState([]);
  const [notes, setNotes] = useState({ thoughts: "", enquiry: "", interested: "" });
  const [outcome, setOutcome] = useState("viewed_only");
  const [soldProductId, setSoldProductId] = useState("");
  const [salePrice, setSalePrice] = useState("");
  const [actingStaffId, setActingStaffId] = useState(owner ? "" : staff?.id || "");
  const [transferToId, setTransferToId] = useState("");

  useEffect(() => {
    setAddress(customer?.address || "");
  }, [customer?.address, customerId]);

  const filteredProducts = useMemo(() => {
    const q = productQuery.trim().toLowerCase();
    const list = q
      ? products.filter((product) => matchesQuery(q, product.brand, product.title, product.sku))
      : products.slice(0, 40);
    return list.slice(0, 40);
  }, [products, productQuery]);

  const staffCanOpen = owner || !staff || staffCustomers(store, staff.id).some((row) => row.id === customerId);

  if (!customer || !staffCanOpen) {
    return (
      <div className="bw-card">
        <p>Customer not found.</p>
        <button type="button" className="bw-btn secondary" onClick={onBack}>Back</button>
      </div>
    );
  }

  const actingStaff = getStaff(actingStaffId) || (owner ? null : staff);
  const visits = profile.visits;
  const status = customerStatus(visits);

  return (
    <>
      <button type="button" className="bw-link bw-back" onClick={onBack}>← Back to {owner ? "boutique" : "customers"}</button>
      <div className="bw-pagehead">
        <div className="bw-person">
          <Avatar name={customer.name} kind={customer.isOldCustomer ? "website" : ""} />
          <div>
            <h1>{customer.name}</h1>
            <p>
              {customer.isOldCustomer ? "Website customer" : customer.registrationNumber}
              {" · "}
              {customer.phone || "No phone"}
              {" · "}
              {getStaff(customer.assignedStaffId)?.name || "Unassigned"}
            </p>
          </div>
        </div>
        <span className={`bw-badge ${status}`}>{statusLabel(status)}</span>
      </div>
      <div className="bw-stats">
        <div><span>Visits</span><strong>{visits.length}</strong></div>
        <div><span>Sales</span><strong>{profile.purchases.length}</strong></div>
        <div><span>Spend</span><strong>{formatInr(profile.revenue)}</strong></div>
        <div><span>Last visit</span><strong style={{ fontSize: "1.05rem" }}>{formatDay(visits[0]?.visitDate)}</strong></div>
      </div>
      <div className="bw-split">
        <div>
          <div className="bw-card">
            <h2>Profile</h2>
            <textarea className="bw-input" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Address (optional)" />
            <button
              type="button"
              className="bw-btn"
              onClick={() => {
                updateCustomerAddress(customer.id, address);
                toast.success("Address saved");
              }}
            >
              Save address
            </button>
          </div>
          {owner && (
            <div className="bw-card">
              <h2>Transfer customer</h2>
              <div className="bw-form-row">
                <select value={transferToId} onChange={(e) => setTransferToId(e.target.value)}>
                  <option value="">Select staff</option>
                  {floorStaff.map((item) => (
                    <option key={item.id} value={item.id}>{item.name}</option>
                  ))}
                </select>
                <button
                  type="button"
                  className="bw-btn"
                  onClick={() => {
                    if (!transferToId) return toast.error("Choose a staff member");
                    transferCustomerToStaff(customer.id, transferToId);
                    toast.success("Customer transferred");
                  }}
                >
                  Transfer
                </button>
              </div>
            </div>
          )}
          <form
            className="bw-card"
            onSubmit={(e) => {
              e.preventDefault();
              if (!actingStaff) {
                toast.error("Select the staff member at the counter");
                return;
              }
              const viewed = products.filter((product) => selectedIds.includes(product.id));
              if (outcome === "purchased" && (!soldProductId || !selectedIds.includes(soldProductId) || !salePrice)) {
                toast.error("Choose the sold product and enter the price");
                return;
              }
              const visit = addVisit({
                customerId: customer.id,
                assistingStaffId: actingStaff.id,
                productsViewed: viewed,
                customerThoughts: notes.thoughts,
                enquiryNotes: notes.enquiry,
                interestedIn: notes.interested,
                outcome,
              });
              if (outcome === "purchased") {
                addSaleToVisit(visit.id, {
                  product: products.find((product) => product.id === soldProductId),
                  soldPrice: salePrice,
                  quantity: 1,
                  staff: actingStaff,
                });
              }
              toast.success("Visit saved");
              setSelectedIds([]);
              setNotes({ thoughts: "", enquiry: "", interested: "" });
              setOutcome("viewed_only");
              setSoldProductId("");
              setSalePrice("");
            }}
          >
            <h2>Log visit</h2>
            {owner && (
              <select value={actingStaffId} onChange={(e) => setActingStaffId(e.target.value)}>
                <option value="">Staff at counter</option>
                {floorStaff.map((item) => (
                  <option key={item.id} value={item.id}>{item.name}</option>
                ))}
              </select>
            )}
            <input className="bw-input" placeholder="Search brand, title, or SKU" value={productQuery} onChange={(e) => setProductQuery(e.target.value)} />
            <div className="bw-checks">
              {filteredProducts.map((product) => (
                <label key={product.id}>
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(product.id)}
                    onChange={(e) => {
                      setSelectedIds((prev) => (e.target.checked ? [...prev, product.id] : prev.filter((id) => id !== product.id)));
                    }}
                  />
                  <span>{product.brand} · {product.sku} · {product.title}</span>
                </label>
              ))}
            </div>
            <textarea className="bw-input" placeholder="Customer thoughts" value={notes.thoughts} onChange={(e) => setNotes({ ...notes, thoughts: e.target.value })} />
            <textarea className="bw-input" placeholder="Enquiry / why no purchase" value={notes.enquiry} onChange={(e) => setNotes({ ...notes, enquiry: e.target.value })} />
            <textarea className="bw-input" placeholder="Interested in" value={notes.interested} onChange={(e) => setNotes({ ...notes, interested: e.target.value })} />
            <div className="bw-form-row">
              <select value={outcome} onChange={(e) => setOutcome(e.target.value)}>
                {VISIT_OUTCOMES.map((item) => (
                  <option key={item.value} value={item.value}>{item.label}</option>
                ))}
              </select>
              {outcome === "purchased" && (
                <>
                  <select value={soldProductId} onChange={(e) => setSoldProductId(e.target.value)}>
                    <option value="">Sold product</option>
                    {products.filter((product) => selectedIds.includes(product.id)).map((product) => (
                      <option key={product.id} value={product.id}>{product.sku}</option>
                    ))}
                  </select>
                  <input className="bw-input" placeholder="Sold price" value={salePrice} onChange={(e) => setSalePrice(e.target.value)} />
                </>
              )}
            </div>
            <button type="submit" className="bw-btn">Save visit</button>
          </form>
        </div>
        <aside>
          <div className="bw-card">
            <h2>Purchases</h2>
            {profile.purchases.length === 0 ? (
              <p className="bw-muted">No purchases yet.</p>
            ) : (
              <ul className="bw-related">
                {profile.purchases.map((sale) => {
                  const visit = visits.find((item) => (item.sales || []).some((row) => row.id === sale.saleId));
                  const product = productRecord(store, sale.productId, sale.sku);
                  return (
                    <li key={sale.saleId}>
                      <Thumb product={product} size="sm" />
                      <div>
                        <button type="button" className="bw-link" onClick={() => onOpenProduct(sale.productId)}>
                          {sale.productTitle || sale.sku}
                        </button>
                        <div className="bw-muted">
                          {visitChannel(visit)}
                          {visit?.orderNumber ? ` · Order ${visit.orderNumber}` : ""}
                          {" · "}
                          {sale.staffName}
                          {product ? ` · Stock ${product.inventory}` : ""}
                        </div>
                      </div>
                      <span>{formatInr(sale.soldPrice)}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <div className="bw-card">
            <h2>Most interested in</h2>
            {profile.mostInterested.length === 0 ? (
              <p className="bw-muted">No interest recorded yet.</p>
            ) : (
              <ul className="bw-related">
                {profile.mostInterested
                  .map((item) => {
                    const product =
                      productRecord(store, item.key, item.key) ||
                      (store.products || []).find((row) => row.title === item.label || row.title === item.key);
                    return { ...item, product };
                  })
                  .filter((item, index, list) => {
                    const id = item.product?.id || item.key;
                    return list.findIndex((row) => (row.product?.id || row.key) === id) === index;
                  })
                  .map((item) => (
                    <li key={item.product?.id || item.key}>
                      <Thumb product={item.product || { brand: item.label }} size="sm" />
                      <button type="button" className="bw-link" onClick={() => item.product && onOpenProduct(item.product.id)}>
                        {item.product?.title || item.label}
                      </button>
                      <span className="bw-muted">{item.product?.sku || ""}</span>
                    </li>
                  ))}
              </ul>
            )}
          </div>
          <div className="bw-card">
            <h2>Visit history</h2>
            {visits.length === 0 ? (
              <p className="bw-muted">No visits yet.</p>
            ) : (
              <ul className="bw-related">
                {visits.map((visit) => (
                  <li key={visit.id} className="plain">
                    <div>
                      <strong>{new Date(visit.visitDate).toLocaleString("en-IN")}</strong>
                      <div className="bw-muted">
                        {visitChannel(visit)}
                        {visit.orderNumber ? ` · Order ${visit.orderNumber}` : ""}
                        {" · "}
                        {getStaff(visit.assistingStaffId)?.name || (isWebsiteVisit(visit) ? "Website" : "Staff")}
                      </div>
                      <div className="bw-actions">
                        {(visit.productsViewed || []).map((product) => (
                          <button key={product.id || product.sku} type="button" className="bw-link" onClick={() => onOpenProduct(product.id)}>
                            {product.sku || product.title}
                          </button>
                        ))}
                        {visit.assistingStaffId && owner && (
                          <button type="button" className="bw-link" onClick={() => onOpenStaff(visit.assistingStaffId)}>
                            Open staff
                          </button>
                        )}
                      </div>
                    </div>
                    <span className={`bw-badge ${visit.outcome === "purchased" ? "sold" : visit.outcome === "follow_up" ? "follow" : "visit"}`}>
                      {formatVisitOutcome(visit.outcome)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>
      </div>
    </>
  );
}

export function BoutiqueProductActivity({ product, onOpenCustomer }) {
  const { user } = useContext(AuthContext);
  const store = useBoutiqueStore();
  if (!product) return null;
  const productId = String(product._id || product.id || "");
  const sku = product.sku || "";
  const owner = isStoreAdmin(user);
  const staff = owner ? null : listStaff().find((row) => row.email === String(user?.email || "").toLowerCase());
  const rows = [];
  for (const visit of store.visits || []) {
    const viewed = (visit.productsViewed || []).some((item) => item.id === productId || item.sku === sku);
    const sold = (visit.sales || []).some((sale) => sale.productId === productId || sale.sku === sku);
    if (!viewed && !sold) continue;
    if (!owner && staff) {
      const mine = visit.assistingStaffId === staff.id || (visit.sales || []).some((sale) => sale.soldByStaffId === staff.id);
      if (!mine) continue;
    }
    const customer = (store.customers || []).find((item) => item.id === visit.customerId);
    rows.push({ visit, customer, sold });
  }
  return (
    <div className="bw-activity">
      <BoutiqueBootstrap />
      <strong>Boutique activity</strong>
      {rows.length === 0 ? (
        <p>No boutique visits or sales for this watch yet.</p>
      ) : (
        <ul>
          {rows.slice(0, 8).map(({ visit, customer, sold }) => (
            <li key={visit.id}>
              <button type="button" className="bw-link" onClick={() => customer && onOpenCustomer(customer.id)}>
                {customer?.name || "Customer"}
              </button>
              <span>
                <span className={`bw-badge ${sold ? "sold" : "visit"}`}>{sold ? "Bought" : "Viewed"}</span>
                {" · "}
                {visitChannel(visit)}
                {visit.orderNumber ? ` · ${visit.orderNumber}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
