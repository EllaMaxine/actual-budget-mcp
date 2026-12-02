import { z } from "zod";

// Shared by the read tools: money text, paging, name lookup, dates. Pure apart from the api calls passed in.
const pad = (n) => String(n).padStart(2, "0");
export const day = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// Actual's numberFormat preference, mapped to the locale Actual itself uses for it.
const LOCALES = { "comma-dot": "en-US", "dot-comma": "de-DE", "space-comma": "fr-FR", "apostrophe-dot": "de-CH", "comma-dot-in": "en-IN" };
// code: [symbol, symbol first, default number format], copied from @actual-app/core 26.12.0 src/shared/currencies.ts (not exported).
const CURRENCIES = {
  AED: ["د.إ", 0, "comma-dot"], ARS: ["Arg$", 1, "dot-comma"], AUD: ["A$", 1, "comma-dot"], BDT: ["৳", 1, "comma-dot-in"],
  BRL: ["R$", 1, "dot-comma"], BYN: ["Br", 0, "space-comma"], CAD: ["CA$", 1, "comma-dot"], CHF: ["CHF", 1, "apostrophe-dot"],
  CLP: ["CLP$", 1, "dot-comma"], CNY: ["¥", 1, "comma-dot"], COP: ["Col$", 1, "dot-comma"], CRC: ["₡", 1, "space-comma"],
  CZK: ["Kč", 0, "space-comma"], DKK: ["kr", 0, "dot-comma"], DOP: ["RD$", 1, "comma-dot"], EGP: ["ج.م", 0, "comma-dot"],
  EUR: ["€", 0, "dot-comma"], GBP: ["£", 1, "comma-dot"], GTQ: ["Q", 1, "comma-dot"], HKD: ["HK$", 1, "comma-dot"],
  HUF: ["Ft", 0, "space-comma"], IDR: ["Rp", 1, "dot-comma"], ILS: ["₪", 1, "comma-dot"], INR: ["₹", 1, "comma-dot-in"],
  IRR: ["﷼", 0, "comma-dot"], JMD: ["J$", 1, "comma-dot"], JPY: ["¥", 1, "comma-dot"], KRW: ["₩", 1, "comma-dot"],
  LKR: ["Rs.", 1, "comma-dot"], MDL: ["L", 0, "dot-comma"], MKD: ["ден", 0, "dot-comma"], MXN: ["$", 1, "comma-dot"],
  MYR: ["RM", 1, "comma-dot"], NOK: ["kr", 0, "space-comma"], PEN: ["S/", 1, "comma-dot"], PHP: ["₱", 1, "comma-dot"],
  PKR: ["Rs.", 1, "comma-dot"], PLN: ["zł", 0, "space-comma"], QAR: ["ر.ق", 0, "comma-dot"], RON: ["lei", 0, "dot-comma"],
  RSD: ["дин", 0, "dot-comma"], RUB: ["₽", 0, "space-comma"], SAR: ["ر.س", 0, "comma-dot"], SEK: ["kr", 0, "space-comma"],
  SGD: ["S$", 1, "comma-dot"], THB: ["฿", 1, "comma-dot"], TRY: ["₺", 1, "dot-comma"], TWD: ["NT$", 1, "comma-dot"],
  TZS: ["TSh", 1, "comma-dot"], UAH: ["₴", 0, "space-comma"], USD: ["$", 1, "comma-dot"], UYU: ["$U", 1, "dot-comma"],
  UZS: ["UZS", 0, "space-comma"], ZAR: ["R", 1, "space-comma"]
};

// Returns {currency, money, prefs}: money(cents) gives {cents, text}, text as Actual shows it (e.g. "-42,10 €").
// Like Actual, the currency only shows when the currency feature is on and a known default currency is set.
// ponytail: always two decimals (Actual stores amounts ×100); hideFraction and 0-decimal currencies are ignored so the text stays exact.
export async function moneyFormat(api) {
  const p = (await api.getPreferences()) ?? {};
  const code = p["flags.currency"] === "true" ? p.defaultCurrencyCode : undefined;
  const [symbol, symbolFirst, format] = (Object.hasOwn(CURRENCIES, code ?? "") && CURRENCIES[code]) || [];
  const currency = symbol ? code : null;
  const number = new Intl.NumberFormat(LOCALES[p.numberFormat || format] ?? "en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const before = p.currencySymbolPosition === "before" || (p.currencySymbolPosition !== "after" && !!symbolFirst);
  const space = p.currencySpaceBetweenAmountAndSymbol === "true" ? " " : "";
  const text = (cents) => {
    const sign = cents < 0 ? "-" : "";
    const t = number.format(Math.abs(cents) / 100).replace(/'/g, "’").replace(/[\u00a0\u202f]/g, " ");
    if (!currency) return sign + t;
    return before ? `${sign}${symbol}${space}${t}` : `${sign}${t}${space}${symbol}`;
  };
  return { currency, money: (cents) => ({ cents, text: text(cents) }), prefs: p };
}

// One page of items, newest/first as given. Says how many there are and where the next page starts.
export function page(items, limit, offset) {
  const shown = items.slice(offset, offset + limit);
  const next = offset + shown.length;
  return { total: items.length, offset, returned: shown.length, next_offset: next < items.length ? next : null, items: shown };
}

// Finds a row by id, or by name ignoring case. Throws a message a model can act on, also when a name is ambiguous.
export function lookup(rows, idOrName, what, tool) {
  const key = String(idOrName).trim();
  const byId = rows.find((r) => r.id === key);
  if (byId) return byId;
  const want = key.toLowerCase();
  const hits = rows.filter((r) => r.name?.toLowerCase() === want);
  if (hits.length > 1) throw new Error(`More than one ${what} is named "${idOrName}" (ids ${hits.map((r) => r.id).join(", ")}); pass one id.`);
  if (!hits.length) throw new Error(`No ${what} with the id or name "${idOrName}". ${tool} lists them.`);
  return hits[0];
}

// A calendar date as YYYY-MM-DD that exists (no 2026-02-30 or 2026-13-45).
export const realDate = (s) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD").refine(realDate, "not a real date");

export const contains = (s, q) => !q || (s ?? "").toLowerCase().includes(q.toLowerCase());
