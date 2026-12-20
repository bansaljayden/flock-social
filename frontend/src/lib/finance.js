/** These are pure functions for calculating business metrics. */

/** Coerce a simulator input to a usable finite number. */
function finite(value) {
  return Number.isFinite(value) ? value : 0;
}

/** This is the predictable, recurring revenue from venue subscriptions. */
export function calculateSubscriptionRevenue(numVenues, subscriptionPrice) {
  return finite(finite(numVenues) * finite(subscriptionPrice));
}

/** This is variable revenue from taking a percentage of each transaction. */
export function calculateTransactionRevenue(numVenues, eventsPerVenue, avgSpend, takeRate) {
  const totalTransactionVolume = finite(numVenues) * finite(eventsPerVenue) * finite(avgSpend);
  const takeRateDecimal = finite(takeRate) / 100;
  return finite(totalTransactionVolume * takeRateDecimal);
}

/** Combined revenue from both streams. */
export function calculateTotalMonthlyRevenue(subscriptionRev, transactionRev) {
  return finite(finite(subscriptionRev) + finite(transactionRev));
}

/** "ARR" means Annual RECURRING Revenue, and it may only include the recurring stream. */
export function calculateAnnualRevenue(monthlyRevenue) {
  return finite(finite(monthlyRevenue) * 12);
}

/** Calculate Monthly Profit (Net Income) */
export function calculateMonthlyProfit(totalRevenue, operatingCosts) {
  return finite(finite(totalRevenue) - finite(operatingCosts));
}

/** Calculate Revenue Per Venue (Unit Economics) */
export function calculateRevenuePerVenue(totalRevenue, numVenues) {
  const venues = finite(numVenues);
  if (venues <= 0) return 0;
  // A subnormal denominator can still overflow the quotient to Infinity even though the
  // zero case is handled.
  return finite(finite(totalRevenue) / venues);
}

/** Break-even = the minimum number of venues needed to cover operating costs. */
export function calculateBreakEven(operatingCosts, subscriptionPrice, eventsPerVenue, avgSpend, takeRate) {
  // Revenue from a single venue.
  const subscriptionPerVenue = finite(subscriptionPrice);
  const transactionPerVenue = finite(eventsPerVenue) * finite(avgSpend) * (finite(takeRate) / 100);
  const revenuePerVenue = subscriptionPerVenue + transactionPerVenue;

  // `> 0` rather than `!== 0`: a zero denominator is not the only broken case.
  if (!(revenuePerVenue > 0)) return Infinity;

  const costs = finite(operatingCosts);
  if (costs <= 0) return 0;

  return Math.ceil(costs / revenuePerVenue);
}

/** Converts a number to a nicely formatted USD string, rounded to whole dollars. */
export function formatCurrency(amount) {
  if (!Number.isFinite(amount)) return 'n/a';
  // Negative zero formats as "-$0", which reads as a rendering bug rather than
  // as nothing. `amount === 0` is true for -0, so this normalises it.
  if (amount === 0) return '$0';
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(amount);
}

/** Profit margin shows what percentage of revenue becomes profit. */
export function calculateProfitMargin(profit, revenue) {
  const rev = finite(revenue);
  if (rev === 0) return 0;
  // Result-checked, not input-checked: a non-zero but subnormal revenue still overflows
  // the quotient.
  return finite((finite(profit) / rev) * 100);
}
