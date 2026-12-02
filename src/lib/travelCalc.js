// Pure trip-cost math shared by the React app and the API server.

export const PURPOSES = ['Internal', 'Client', 'Partner', 'Conference', 'Other'];

/** What a trip is for, in the traveler's words: [key on trip.purpose, label, hint]. Whoever approves the request reads these. */
export const PURPOSE_FIELDS = [
  ['outcomes', 'What we expect to get out of it', 'The result this trip should produce: a decision, a signed deal, a proposal shaped, a relationship opened…'],
  ['meeting', 'Who we expect to meet', 'People and organizations, and which of them are confirmed'],
  ['lined_up', 'What we have lined up', 'Meetings on the calendar, demos, briefings, dinners, booth time…'],
];

/** The month `n` months after "YYYY-MM" (before it when negative). */
export function shiftMonth(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const i = y * 12 + (m - 1) + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
}

const MS_DAY = 86400000;
const toDate = (iso) => new Date(`${iso}T00:00:00Z`);
const toIso = (d) => d.toISOString().slice(0, 10);

// A trip's flight search limits, set under Airfare: departure window (whole hours, local time, each way) and layovers per direction.
export const FLIGHT_DEFAULTS = { earliestDepart: 10, latestDepart: 20, maxLayovers: 0 };
export const MAX_LAYOVERS = 2;

/** 10 -> "10am", 0 -> "12am", 12 -> "12pm". */
export const hourLabel = (h) => `${h % 12 || 12}${h < 12 ? 'am' : 'pm'}`;

/** The limits on `airfare`, falling back to the defaults for older trips and for anything out of range. */
export function flightPrefs(airfare = {}) {
  const pick = (v, min, max, d) => (v !== '' && v != null && Number.isInteger(Number(v)) && Number(v) >= min && Number(v) <= max ? Number(v) : d);
  const earliestDepart = pick(airfare.earliestDepart, 0, 23, FLIGHT_DEFAULTS.earliestDepart);
  const latestDepart = pick(airfare.latestDepart, 0, 23, FLIGHT_DEFAULTS.latestDepart);
  const window = earliestDepart < latestDepart ? { earliestDepart, latestDepart } : { earliestDepart: FLIGHT_DEFAULTS.earliestDepart, latestDepart: FLIGHT_DEFAULTS.latestDepart };
  return { ...window, maxLayovers: pick(airfare.maxLayovers, 0, MAX_LAYOVERS, FLIGHT_DEFAULTS.maxLayovers) };
}

/** Whether these limits (from flightPrefs) differ from the defaults. */
export const flightLimitsChanged = (p) => Object.keys(FLIGHT_DEFAULTS).some((k) => p[k] !== FLIGHT_DEFAULTS[k]);

export function addDays(iso, n) {
  return toIso(new Date(toDate(iso).getTime() + n * MS_DAY));
}

/** Trip dates for an event: arrive the day before it starts and leave the day after it ends. */
export function eventTripDates(event) {
  return { date_from: addDays(event.date_from, -1), date_to: addDays(event.date_to || event.date_from, 1) };
}

/** Calendar-year quarter, e.g. "2026 Q1". */
export function quarterFor(iso) {
  if (!iso) return '';
  const [y, m] = iso.split('-').map(Number);
  return `${y} Q${Math.floor((m - 1) / 3) + 1}`;
}

export const isQuarter = (s) => /^\d{4} Q[1-4]$/.test(s || '');

/** The first day of a quarter: "2026 Q4" → "2026-10-01". */
export function quarterStart(q) {
  const [y, n] = q.split(' Q').map(Number);
  return `${y}-${String((n - 1) * 3 + 1).padStart(2, '0')}-01`;
}

/** A quarter's three months as "YYYY-MM". */
export function quarterMonths(q) {
  const [y, n] = q.split(' Q').map(Number);
  return [0, 1, 2].map((i) => `${y}-${String((n - 1) * 3 + 1 + i).padStart(2, '0')}`);
}

/** The quarter `n` quarters after `q` (before it when negative): shiftQuarter("2026 Q4", 1) → "2027 Q1". */
export function shiftQuarter(q, n) {
  const [y, k] = q.split(' Q').map(Number);
  const i = y * 4 + (k - 1) + n;
  return `${Math.floor(i / 4)} Q${(i % 4) + 1}`;
}

/** The quarter containing `iso` (default today) and the `count - 1` quarters after it, e.g. ["2026 Q4", "2027 Q1", …]. */
export function upcomingQuarters(count = 4, iso = new Date().toLocaleDateString('en-CA')) {
  const [y, m] = iso.split('-').map(Number);
  const start = y * 4 + Math.floor((m - 1) / 3);
  return Array.from({ length: count }, (_, i) => `${Math.floor((start + i) / 4)} Q${((start + i) % 4) + 1}`);
}

export function eachDate(from, to) {
  if (!from || !to || to < from) return [];
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

export const nightsBetween = (a, b) => (a && b && b > a ? Math.round((toDate(b) - toDate(a)) / MS_DAY) : 0);

/** Lodging rate for a date given GSA seasons [{begin:'MM-DD', end:'MM-DD', lodging}] (handles wrap-around seasons). */
export function lodgingRateOn(seasons = [], iso) {
  const md = iso.slice(5);
  const hit = seasons.find((s) => (s.begin <= s.end ? md >= s.begin && md <= s.end : md >= s.begin || md <= s.end));
  return hit ? Number(hit.lodging) : seasons.length ? Number(seasons[0].lodging) : 0;
}

const num = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? null : Number(v));

/**
 * Hotel taxes and fees assumed on top of the nightly rate (GSA lodging rates exclude them). US hotel
 * occupancy and sales taxes plus fees typically run 13–18%; a hotel can set its own rate instead.
 */
export const DEFAULT_HOTEL_TAX_PCT = 15;

/** Extra hotel fees someone can add to a stay: resort, parking, … charged per night or once per stay. */
export const FEE_PER = [['night', 'per night'], ['stay', 'per stay']];

/**
 * A hotel stay: the room (nightly rate × nights), taxes and fees on the room at `taxPct`
 * (default DEFAULT_HOTEL_TAX_PCT), and any custom fees.
 */
export function lodgingSegmentCost(seg = {}) {
  const nights = eachDate(seg.checkIn, seg.checkOut ? addDays(seg.checkOut, -1) : null);
  const override = num(seg.overrideRate);
  const perNight = nights.map((d) => ({ date: d, rate: override ?? lodgingRateOn(seg.rates?.seasons, d) }));
  const room = perNight.reduce((s, n) => s + n.rate, 0);
  const taxPct = num(seg.taxPct) ?? DEFAULT_HOTEL_TAX_PCT;
  const taxes = Math.round(room * taxPct) / 100;
  const fees = (seg.fees || []).map((f) => {
    const amount = num(f.amount) ?? 0;
    return { ...f, total: f.per === 'stay' ? amount : amount * perNight.length };
  });
  const feesTotal = fees.reduce((s, f) => s + f.total, 0);
  return { nights: perNight.length, perNight, room, taxPct, taxes, fees, feesTotal, total: room + taxes + feesTotal };
}

/**
 * M&IE per GSA: full daily rate for each day of travel, 75% on the first and last day.
 * The daily rate comes from the lodging segment where the traveler sleeps that
 * night (or checks out, on the final day); otherwise the destination rate.
 */
export function mieCost(trip = {}) {
  const days = eachDate(trip.date_from, trip.date_to);
  const fallback = num(trip.mie?.overrideRate) ?? num(trip.mie?.rates?.mie) ?? 0;
  const segs = trip.lodging || [];
  const rateFor = (d, isLast) => {
    if (num(trip.mie?.overrideRate) != null) return fallback;
    const seg = segs.find((s) => s.checkIn && s.checkOut && (isLast ? d > s.checkIn && d <= s.checkOut : d >= s.checkIn && d < s.checkOut));
    return num(seg?.overrideMie) ?? num(seg?.rates?.mie) ?? fallback;
  };
  const breakdown = days.map((d, i) => {
    const first = i === 0;
    const last = i === days.length - 1;
    const full = rateFor(d, last && !first);
    const pct = first || last ? 0.75 : 1;
    return { date: d, rate: full, pct, amount: full * pct };
  });
  return { days: days.length, breakdown, total: breakdown.reduce((s, b) => s + b.amount, 0) };
}

export function airfareCost(a = {}) {
  if (a.mode === 'none') return 0;
  if (a.mode === 'booked') return num(a.bookedAmount) ?? 0;
  return num(a.estimate?.lowestPrice) ?? 0;
}

export function povCost(p = {}) {
  if (!p.enabled) return 0;
  return (num(p.miles) ?? 0) * (p.roundTrip ? 2 : 1) * (num(p.rate) ?? 0);
}

export function carCost(c = {}) {
  if (!c.enabled) return 0;
  if (c.mode === 'booked') return num(c.bookedAmount) ?? 0;
  return num(c.estimate?.totalEstimate) ?? 0;
}

export function tripCosts(trip = {}) {
  const lodging = (trip.lodging || []).map(lodgingSegmentCost);
  const costs = {
    airfare: airfareCost(trip.airfare),
    train: num(trip.train) ?? 0,
    pov: povCost(trip.pov),
    car: carCost(trip.car),
    lodging: lodging.reduce((s, l) => s + l.total, 0),
    lodgingRoom: lodging.reduce((s, l) => s + l.room, 0),
    lodgingTaxes: lodging.reduce((s, l) => s + l.taxes, 0),
    lodgingFees: lodging.reduce((s, l) => s + l.feesTotal, 0),
    mie: mieCost(trip).total,
    events: (trip.events || []).reduce((s, e) => s + (num(e.fee) ?? 0), 0), // registration and other event fees
  };
  costs.travel = costs.airfare + costs.train + costs.pov + costs.car;
  costs.total = costs.travel + costs.lodging + costs.mie + costs.events;
  return costs;
}

/** The amounts someone can set by hand when they lock a trip's estimate. */
export const LOCK_FIELDS = [['airfare', 'Airfare'], ['train', 'Train / Tram'], ['pov', 'POV'], ['car', 'Car rental'], ['lodging', 'Lodging'], ['mie', 'M&IE'], ['events', 'Events & Other']];

/** The sum of a locked estimate's amounts, to the cent. */
export const lockSum = (costs = {}) => Math.round(LOCK_FIELDS.reduce((s, [k]) => s + (num(costs[k]) ?? 0), 0) * 100) / 100;

/** What a locked estimate comes to: the total cost override when there is one, whatever the amounts add up to. */
export const lockTotal = (costs, override) => num(override) ?? lockSum(costs);

export const usd = (n) =>
  (Number(n) || 0).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 });
