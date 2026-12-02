// Pipedrive's deal fields as KIT names and shows them. The fields themselves (and their choices) come from Pipedrive;
// this only says what KIT calls a few of them and which ones sit on the new-ticket form and in a ticket's Details box.

const norm = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** What KIT calls a Pipedrive deal field, where the two differ. (Account is the territory, and has its own place.) */
const KIT_LABELS = [
  ['google deal', 'Google Solution'],
  ['knexus ip', 'Knexus IP'],
  ['linked project', 'Linked Delivery'],
  ['rfp release date', 'RFP Release Date'],
  ['if sub prime contractor', 'Prime Contractor'],
  ['govwin link', 'GovWin link'],
];
export const kitFieldLabel = (name) => KIT_LABELS.find(([start]) => norm(name).startsWith(start))?.[1] || name;

/** The deal fields asked for on a new pipeline ticket and shown in the Details box, in this order. */
const BOX_FIELDS = ['capability area', 'opportunity type', 'google deal', 'google fsr', 'knexus ip'];
const pick = (starts, fields) => starts.map((start) => (fields || []).find((f) => f.custom && norm(f.name).startsWith(start))).filter(Boolean);
export const boxFields = (fields) => pick(BOX_FIELDS, fields);

/** Every deal field the Details box shows, in its order: the new-ticket ones, then the deal's dates, who primes it and its GovWin link. */
const PRIME_OR_SUB = 'prime or sub';
const PRIME_CONTRACTOR = 'if sub prime contractor';
const GOVWIN = 'govwin link';
const DETAILS_FIELDS = [...BOX_FIELDS, 'rfp release date', 'proposal due date', PRIME_OR_SUB, PRIME_CONTRACTOR, GOVWIN];
export const detailsBoxFields = (fields) => pick(DETAILS_FIELDS, fields);
const named = (start) => (field) => norm(field?.name).startsWith(start);
export const isPrimeOrSub = named(PRIME_OR_SUB);
export const isPrimeContractor = named(PRIME_CONTRACTOR);
export const isGovWin = named(GOVWIN);
/** The proposal's dates (Pipedrive's RFP Release Date and Proposal Due Date): in the Details box only on a ticket staffed for a Proposal. */
export const isProposalDate = (field) => named('rfp release date')(field) || named('proposal due date')(field);
/** Whether a field of this name holds the contract's length (the server's isTermField, which the Close to closing list uses too). */
export const isTermField = (name) => /expected contract term|contract term|period of performance|pop\b/i.test(name || '') && !/period of performance end|pop end/i.test(name || '');
/** Whether the Details box holds this field (a definition or a ticket's value: anything with a name), so no other form repeats it. */
export const inDetailsBox = (field) => DETAILS_FIELDS.some((start) => named(start)(field)) || isTermField(field?.name);

/**
 * Prime or Sub is free text in Pipedrive and a choice in KIT. What was typed there reads as the choice it means
 * ("prime ", "Sub-contractor"); anything else ("TBD", "Either") is kept as it is, and offered as a third choice.
 */
export const PRIME_SUB = ['Prime', 'Sub'];
export function primeOrSub(text) {
  const t = norm(text);
  if (/^prime( contractor)?$/.test(t)) return 'Prime';
  if (/^sub( ?contractor)?$/.test(t)) return 'Sub';
  return String(text ?? '').trim();
}

/** A contract's length as the Close to closing list shows it: whole years or months when the text typed reads as one, else the text. */
export const durationText = ({ months, text }) => (months ? (months % 12 === 0 ? `${months / 12} yr` : `${months} mo`) : text || '');

/**
 * The choices to offer for a field: Pipedrive's. Google Solution is a plain Yes or No in KIT, so its other Pipedrive
 * choices (N/A) are offered only on a deal that already has one.
 */
export function fieldChoices(field, current) {
  if (isPrimeOrSub(field)) return current && !PRIME_SUB.includes(current) ? [...PRIME_SUB, current] : PRIME_SUB;
  const labels = (field.options || []).map((o) => o.label);
  if (!norm(field.name).startsWith('google deal')) return labels;
  const yesNo = labels.filter((l) => ['yes', 'no'].includes(l.toLowerCase()));
  if (!yesNo.length) return labels;
  return current && !yesNo.includes(current) ? [...yesNo, current] : yesNo;
}
