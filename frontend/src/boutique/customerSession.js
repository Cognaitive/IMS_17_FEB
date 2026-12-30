const KEY = 'samay_ims_customer_session_v1'

export function readCustomerSession() {
  try {
    const raw = localStorage.getItem(KEY)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

export function writeCustomerSession(session) {
  if (session) localStorage.setItem(KEY, JSON.stringify(session))
  else localStorage.removeItem(KEY)
}

export function clearCustomerSession() {
  localStorage.removeItem(KEY)
}
