/** Empty local fallback until the live IMS catalog sync fills products and staff. */
export function createInitialState() {
  return {
    staff: [],
    customers: [],
    visits: [],
    products: [],
    brandExperts: {},
    staffCodes: {},
    regSeq: 1,
    mockDataVersion: 5,
  };
}
