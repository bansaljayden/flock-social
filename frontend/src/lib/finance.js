function finite(value) {
  return Number.isFinite(value) ? value : 0;
}

export function calculateSubscriptionRevenue(numVenues, subscriptionPrice) {
  return finite(finite(numVenues) * finite(subscriptionPrice));
}

export function calculateTransactionRevenue(numVenues, eventsPerVenue, avgSpend, takeRate) {
  const totalTransactionVolume = finite(numVenues) * finite(eventsPerVenue) * finite(avgSpend);
  const takeRateDecimal = finite(takeRate) / 100;
  return finite(totalTransactionVolume * takeRateDecimal);
}

export function calculateTotalMonthlyRevenue(subscriptionRev, transactionRev) {
  return finite(finite(subscriptionRev) + finite(transactionRev));
}

/** ARR may only include the recurring stream. */
export function calculateAnnualRevenue(monthlyRevenue) {
  return finite(finite(monthlyRevenue) * 12);
}

export function calculateMonthlyProfit(totalRevenue, operatingCosts) {
  return finite(finite(totalRevenue) - finite(operatingCosts));
}

export function calculateRevenuePerVenue(totalRevenue, numVenues) {
  const venues = finite(numVenues);
  if (venues <= 0) return 0;
  // A subnormal denominator can still overflow the quotient to Infinity.
  return finite(finite(totalRevenue) / venues);
}

export function calculateBreakEven(operatingCosts, subscriptionPrice, eventsPerVenue, avgSpend, takeRate) {
  const subscriptionPerVenue = finite(subscriptionPrice);
  const transactionPerVenue = finite(eventsPerVenue) * finite(avgSpend) * (finite(takeRate) / 100);
  const revenuePerVenue = subscriptionPerVenue + transactionPerVenue;

  if (!(revenuePerVenue > 0)) return Infinity;

  const costs = finite(operatingCosts);
  if (costs <= 0) return 0;

  return Math.ceil(costs / revenuePerVenue);
}

export function formatCurrency(amount) {
  if (!Number.isFinite(amount)) return 'n/a';
  // Negative zero formats as "-$0".
  if (amount === 0) return '$0';
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(amount);
}

export function calculateProfitMargin(profit, revenue) {
  const rev = finite(revenue);
  if (rev === 0) return 0;
  // A subnormal revenue still overflows the quotient.
  return finite((finite(profit) / rev) * 100);
}
