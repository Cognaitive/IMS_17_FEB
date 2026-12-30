"use strict";

function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const keys = Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
}

function sameValue(a, b) {
  return stableStringify(a) === stableStringify(b);
}

function indexById(list) {
  const map = new Map();
  for (const item of list || []) {
    if (item && item.id) map.set(String(item.id), item);
  }
  return map;
}

// Apply a local change only where the server still holds the base value.
// When both sides changed the same key differently, the value already stored wins.
function mergeRecord(base, local, server) {
  const keys = new Set([
    ...Object.keys(base || {}),
    ...Object.keys(local || {}),
    ...Object.keys(server || {}),
  ]);
  const out = {};
  for (const key of keys) {
    if (key === "__proto__") continue;
    const b = base ? base[key] : undefined;
    const l = local ? local[key] : undefined;
    const s = server ? server[key] : undefined;
    const value = !sameValue(l, b) && sameValue(s, b) ? l : s;
    if (value !== undefined) out[key] = value;
  }
  return out;
}

// Keep the assigned staff and the assignment source from the same side.
function mergeCustomer(base, local, server) {
  const merged = mergeRecord(base, local, server);
  const pair = (row) => [row.assignedStaffId ?? null, row.assignmentSource ?? null];
  const source = !sameValue(pair(local), pair(base)) && sameValue(pair(server), pair(base)) ? local : server;
  for (const key of ["assignedStaffId", "assignmentSource"]) {
    if (source[key] === undefined) delete merged[key];
    else merged[key] = source[key];
  }
  return merged;
}

function mergeVisit(base, local, server) {
  const merged = mergeRecord(base, local, server);
  merged.sales = mergeCollection(base.sales, local.sales, server.sales);
  return merged;
}

// A delete applies unless the other side edited the same record; then the edit is kept.
function mergeOne(base, local, server, mergeItem) {
  if (!base) {
    if (local && server) return mergeItem({}, local, server);
    return local || server || null;
  }
  if (!local && !server) return null;
  if (!local) return sameValue(server, base) ? null : server;
  if (!server) return sameValue(local, base) ? null : local;
  return mergeItem(base, local, server);
}

function mergeCollection(baseList, localList, serverList, mergeItem = mergeRecord) {
  const base = indexById(baseList);
  const local = indexById(localList);
  const server = indexById(serverList);
  const out = (serverList || []).filter((item) => item && !item.id);
  for (const id of new Set([...server.keys(), ...local.keys()])) {
    const merged = mergeOne(base.get(id), local.get(id), server.get(id), mergeItem);
    if (merged) out.push(merged);
  }
  return out;
}

function snapshotState(state) {
  return {
    customers: Array.isArray(state && state.customers) ? state.customers : [],
    visits: Array.isArray(state && state.visits) ? state.visits : [],
    brandExperts:
      state && state.brandExperts && typeof state.brandExperts === "object" ? state.brandExperts : {},
    staffCodes: state && state.staffCodes && typeof state.staffCodes === "object" ? state.staffCodes : {},
    regSeq: Number(state && state.regSeq) > 0 ? Number(state.regSeq) : 1,
  };
}

function mergeBoutiqueState(baseState, localState, serverState) {
  const base = snapshotState(baseState);
  const local = snapshotState(localState);
  const server = snapshotState(serverState);
  let regSeq = Math.max(base.regSeq, local.regSeq, server.regSeq);

  // Two clients can hand out the same registration number; renumber the later arrival.
  const known = indexById(server.customers);
  const taken = new Set(server.customers.map((row) => row && row.registrationNumber).filter(Boolean));
  const customers = mergeCollection(base.customers, local.customers, server.customers, mergeCustomer).map(
    (row) => {
      if (!row.id || known.has(String(row.id)) || !row.registrationNumber) return row;
      let next = row;
      const match = /^(SW-\d{4}-)\d+$/.exec(row.registrationNumber);
      if (match && taken.has(row.registrationNumber)) {
        let number;
        do {
          regSeq += 1;
          number = `${match[1]}${String(regSeq).padStart(5, "0")}`;
        } while (taken.has(number));
        next = { ...row, registrationNumber: number };
      }
      taken.add(next.registrationNumber);
      return next;
    }
  );

  return {
    customers,
    visits: mergeCollection(base.visits, local.visits, server.visits, mergeVisit),
    brandExperts: mergeRecord(base.brandExperts, local.brandExperts, server.brandExperts),
    staffCodes: mergeRecord(base.staffCodes, local.staffCodes, server.staffCodes),
    regSeq,
  };
}

module.exports = {
  mergeBoutiqueState,
  snapshotState,
  sameValue,
};
