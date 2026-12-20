/**
 * Safari with "Block all cookies" throws on every localStorage call, and a full quota
 * throws on every write.
 */

export const lsGet = (key) => {
  try { return localStorage.getItem(key); } catch { return null; }
};

export const lsSet = (key, value) => {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
};

export const lsRemove = (key) => {
  try { localStorage.removeItem(key); return true; } catch { return false; }
};
