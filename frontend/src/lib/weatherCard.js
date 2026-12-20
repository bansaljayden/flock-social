/**
 * The card over the selected day on the Plans tab draws one reading: today's from GET
 * /api/weather, or one day of GET /api/weather/forecast for a day ahead.
 */
const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

export function weatherForCard(reading) {
  if (!reading || typeof reading !== 'object') return null;
  const temp = finite(reading.temp);
  if (temp === null) return null;
  const feelsLike = finite(reading.feelsLike);
  const humidity = finite(reading.humidity);
  const windSpeed = finite(reading.windSpeed);
  const details = [];
  if (feelsLike !== null) details.push({ key: 'feelsLike', label: 'Feels like', value: `${Math.round(feelsLike)}°`, unit: '' });
  if (humidity !== null) details.push({ key: 'humidity', label: 'Humidity', value: `${Math.round(humidity)}%`, unit: '' });
  if (windSpeed !== null) details.push({ key: 'windSpeed', label: 'Wind', value: String(Math.round(windSpeed)), unit: ' mph' });
  return {
    temp,
    conditions: typeof reading.conditions === 'string' ? reading.conditions : '',
    // A number or null, for the high-wind line: null is never over 20.
    windSpeed,
    details,
  };
}

export default weatherForCard;
