import { getSettings } from "../models/Settings";

/** Convert a native-currency amount using manual rates expressed in base units per currency unit. */
export function convertToBase(amount: number, currency: string | undefined, baseCurrency: string, rates: Map<string, number>): number {
  const code = currency ?? baseCurrency;
  const sourceRate = rates.get(code);
  const baseRate = rates.get(baseCurrency);
  if (sourceRate === undefined || baseRate === undefined) {
    throw new Error(`Missing exchange rate for ${sourceRate === undefined ? code : baseCurrency}`);
  }
  return amount * sourceRate / baseRate;
}

export async function getCurrencyRates(userId: string) {
  const settings = await getSettings(userId);
  const currencies = settings.currencies ?? [];
  const baseCurrency = settings.baseCurrency ?? "INR";
  const rates = new Map(currencies.map((c) => [c.code, c.rateToBase] as const));
  if (!rates.has(baseCurrency)) rates.set(baseCurrency, 1);
  return { baseCurrency, rates };
}
