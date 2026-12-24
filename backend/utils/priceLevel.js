const PRICE_LEVELS = {
  PRICE_LEVEL_FREE: 0,
  PRICE_LEVEL_INEXPENSIVE: 1,
  PRICE_LEVEL_MODERATE: 2,
  PRICE_LEVEL_EXPENSIVE: 3,
  PRICE_LEVEL_VERY_EXPENSIVE: 4,
};

// Google's price enum as the 0 to 4 number the crowd model takes.
const priceLevelToNum = (priceLevel) => PRICE_LEVELS[priceLevel] ?? null;

module.exports = { priceLevelToNum };
