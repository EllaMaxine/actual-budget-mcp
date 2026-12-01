// Shared by the read tools: money text, paging, name lookup, dates. Pure apart from the api calls passed in.
const pad = (n) => String(n).padStart(2, "0");
export const day = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// Actual's numberFormat preference, mapped to the locale Actual itself uses for it.
const LOCALES = { "comma-dot": "en-US", "dot-comma": "de-DE", "space-comma": "fr-FR", "apostrophe-dot": "de-CH", "comma-dot-in": "en-IN" };

// Returns {currency, money}: money(cents) gives {cents, text}, text as the budget shows it (e.g. "-42,10 €").
// Like Actual, the currency only shows when the currency feature is on and a default currency is set.
// ponytail: always two decimals (Actual stores amounts ×100); hideFraction is ignored so the text stays exact.
export async function moneyFormat(api) {
  const p = (await api.getPreferences()) ?? {};
  const locale = LOCALES[p.numberFormat] ?? "en-US";
  const number = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const plain = (cents) => {
    const t = number.format(Math.abs(cents) / 100).replace(/'/g, "’").replace(/[  ]/g, " ");
    return { sign: cents < 0 ? "-" : "", t };
  };
  let currency = p["flags.currency"] === "true" && p.defaultCurrencyCode ? p.defaultCurrencyCode : null;
  let symbol, before;
  if (currency) {
    try {
      const parts = new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay: "narrowSymbol" }).formatToParts(1);
      symbol = parts.find((x) => x.type === "currency").value;
      before = p.currencySymbolPosition ? p.currencySymbolPosition === "before" : parts.findIndex((x) => x.type === "currency") < parts.findIndex((x) => x.type === "integer");
    } catch {
      currency = null; // a code Intl does not know: plain numbers
    }
  }
  const space = p.currencySpaceBetweenAmountAndSymbol === "true" ? " " : "";
  const text = (cents) => {
    const { sign, t } = plain(cents);
    if (!currency) return sign + t;
    return before ? `${sign}${symbol}${space}${t}` : `${sign}${t}${space}${symbol}`;
  };
  return { currency, money: (cents) => ({ cents, text: text(cents) }) };
}

// One page of items, newest/first as given. Says how many there are and where the next page starts.
export function page(items, limit, offset) {
  const shown = items.slice(offset, offset + limit);
  const next = offset + shown.length;
  return { total: items.length, offset, returned: shown.length, next_offset: next < items.length ? next : null, items: shown };
}

// Finds a row by id, or by name ignoring case. Throws a message a model can act on.
export function lookup(rows, idOrName, what, tool) {
  const want = String(idOrName).toLowerCase();
  const hit = rows.find((r) => r.id === idOrName) ?? rows.find((r) => r.name?.toLowerCase() === want);
  if (!hit) throw new Error(`No ${what} with the id or name "${idOrName}". ${tool} lists them.`);
  return hit;
}

export const contains = (s, q) => !q || (s ?? "").toLowerCase().includes(q.toLowerCase());
