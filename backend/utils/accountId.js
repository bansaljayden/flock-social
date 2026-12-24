// An account id as a number, so '5' and 5 share one allowance, or null for anything that is not one.
// Number(null), Number('') and Number([]) are all 0: a loose check would give every unknown caller
// one shared allowance.
module.exports = function accountId(userId) {
  if (typeof userId !== 'number' && typeof userId !== 'string') return null;
  const n = Number(userId);
  return Number.isInteger(n) && n > 0 ? n : null;
};
