// Country helpers: names, flags, and a best guess of the user's country.

const names = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
const NOT_COUNTRIES = new Set(["EU", "EZ", "UN", "QO", "XA", "XB", "ZZ"]);

// All country codes the browser knows, sorted by name
export const COUNTRIES = (() => {
  const list = [];
  for (let a = 65; a <= 90; a++) {
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      const name = names.of(code);
      if (name && name !== code && !NOT_COUNTRIES.has(code)) list.push({ code, name });
    }
  }
  return list.sort((x, y) => x.name.localeCompare(y.name));
})();

export function countryName(code) {
  return (code && names.of(code)) || "Unknown";
}

export function flag(code) {
  if (!code || code.length !== 2) return "🌐";
  return String.fromCodePoint(...[...code.toUpperCase()].map((c) => 127397 + c.charCodeAt(0)));
}

// Time zone is more reliable than language (many Indians use English-US settings)
const TZ_COUNTRY = {
  "Asia/Kolkata": "IN", "Asia/Calcutta": "IN", "Asia/Kathmandu": "NP",
  "Asia/Katmandu": "NP", "Asia/Dhaka": "BD", "Asia/Thimphu": "BT",
  "Asia/Colombo": "LK", "Asia/Karachi": "PK", "Asia/Dubai": "AE",
};

export function guessCountry() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (TZ_COUNTRY[tz]) return TZ_COUNTRY[tz];
    const region = new Intl.Locale(navigator.language).maximize().region;
    if (region && names.of(region)) return region;
  } catch {
    /* ignore */
  }
  return "IN";
}
