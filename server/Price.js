export function calculatePrice(distanceKm, weightKg) {
  const amountInRupees = 50 + distanceKm * 10 + weightKg * 5;
  const USD_RATE = 83.5;
  const amountInUSD = amountInRupees / USD_RATE;
  console.log(amountInUSD);
  return `$${amountInUSD.toFixed(2)}`;
}