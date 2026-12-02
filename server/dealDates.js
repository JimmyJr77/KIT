// The dates a pipeline ticket shares between its Pipedrive deal fields and its staffing events.
//
// Pipedrive has an RFP Release Date and a Proposal Due Date on the deal. In KIT those are the Proposal staffing event's
// dates too: the event's due date and the deal's Proposal Due Date are one date, kept the same whichever is changed, and
// the event shows the deal's RFP Release Date as it is. Both stay Pipedrive's fields (they keep their key), so a change
// in KIT is sent and a change in Pipedrive comes back on the next pull.
import { db, json } from './db.js';
import { customDealFields } from './services/pipedriveFields.js';

export const PROPOSAL = 'Proposal';
export const PROPOSAL_DUE = 'Proposal Due Date';
export const RFP_RELEASE = 'RFP Release Date';

const norm = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const defOf = (name) => customDealFields().find((f) => norm(f.name).startsWith(norm(name))) || null;
const at = (list, name, def) => list.findIndex((f) => (def ? f.key === def.key : !f.key && norm(f.name) === norm(name)));

/** The deal date of this name on a ticket's custom_fields (a list, or its JSON): 'YYYY-MM-DD', or null. */
export function dealDate(customFields, name) {
  const list = Array.isArray(customFields) ? customFields : json.parse(customFields, []);
  const v = list[at(list, name, defOf(name))]?.value;
  return isDate(v) ? v : null;
}

/** The custom_fields list with the deal date of this name set (null or '' takes it off). Pipedrive's field keeps its key. */
export function withDealDate(customFields, name, date) {
  const list = [...(Array.isArray(customFields) ? customFields : json.parse(customFields, []))];
  const def = defOf(name);
  const i = at(list, name, def);
  const value = isDate(date) ? date : null;
  if (!value) { if (i >= 0) list.splice(i, 1); } else {
    const entry = { ...(def ? { key: def.key } : {}), name: def?.name || name, value };
    if (i >= 0) list[i] = entry; else list.push(entry);
  }
  return list;
}

/** Set one of a ticket's deal dates. Returns whether it changed. */
export function setDealDate(ticketId, name, date) {
  const t = db.prepare('SELECT id, custom_fields FROM tickets WHERE id = ?').get(ticketId);
  if (!t || dealDate(t.custom_fields, name) === (isDate(date) ? date : null)) return false;
  db.prepare("UPDATE tickets SET custom_fields = ?, updated_at = datetime('now') WHERE id = ?").run(json.str(withDealDate(t.custom_fields, name, date)), t.id);
  return true;
}

/**
 * Make a ticket's open Proposal staffing event and its deal's Proposal Due Date the same date. `wins` says which was just
 * changed and so is right, even when it was cleared: 'field' (the deal field: the Details box, Deal details) or 'event'
 * (the event's due date). With neither (a pull, a new event with no date), the deal's date wins when it has one, and
 * otherwise the event's date fills it in. A ticket with no open Proposal event is left alone.
 */
export function linkProposalDate(ticketId, wins = null) {
  const t = db.prepare("SELECT id, custom_fields FROM tickets WHERE id = ? AND ticket_type = 'bid'").get(ticketId);
  if (!t) return;
  const event = db.prepare('SELECT id, step_date FROM ticket_process_steps WHERE ticket_id = ? AND step_type = ? AND completed_at IS NULL ORDER BY id DESC LIMIT 1').get(t.id, PROPOSAL);
  if (!event) return;
  const ofField = dealDate(t.custom_fields, PROPOSAL_DUE);
  const ofEvent = isDate(event.step_date) ? event.step_date : null;
  if (ofField === ofEvent) return;
  const date = wins === 'field' ? ofField : wins === 'event' ? ofEvent : ofField || ofEvent;
  if (date !== ofEvent) db.prepare('UPDATE ticket_process_steps SET step_date = ? WHERE id = ?').run(date, event.id);
  if (date !== ofField) setDealDate(t.id, PROPOSAL_DUE, date);
}
