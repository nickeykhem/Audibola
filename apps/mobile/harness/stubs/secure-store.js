// Stub for expo-secure-store in the node harness.
const mem = new Map();
export async function setItemAsync(k, v) { mem.set(k, v); }
export async function getItemAsync(k) { return mem.has(k) ? mem.get(k) : null; }
export async function deleteItemAsync(k) { mem.delete(k); }
