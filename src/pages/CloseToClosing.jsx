import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { X, ArrowUp, ArrowDown, Download, Loader2, ListPlus, Plus, ChevronDown, ChevronRight, ChevronsUpDown, ChevronsDownUp, ChevronUp, Trash2 } from 'lucide-react';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { fullName, shortDate, stamp, todayIso } from '../lib/format.js';
import { usd, quarterFor } from '../lib/travelCalc.js';
import { MentionText } from '../components/MentionTextarea.jsx';
import NoteBox from '../components/NoteBox.jsx';
import { nameOnLight } from '../lib/brand.js';
import { byTags, LabelList } from '../components/Labels.jsx';
import TicketTimeline from './TicketTimeline.jsx';
import PipelineHeader, { AddExistingButton, useOwnerTerritoryFilter, useStoredTags, useStoredScope } from '../components/PipelineHeader.jsx';
import { useStored } from '../lib/stored.js';
import { durationText } from '../lib/dealFields.js';

const money = (n) => (n == null ? '—' : usd(n).replace('.00', ''));
// The standings someone sets while the deal is open. A deal that's paid or closed reads Closed instead.
const STATUSES = [
  { key: 'on_track', label: 'On-Track', tone: 'bg-emerald-50 text-emerald-800 ring-emerald-200' },
  { key: 'off_up', label: 'Off-Track Trending Up', tone: 'bg-lime-50 text-lime-800 ring-lime-200' },
  { key: 'off_steady', label: 'Off-Track Steady', tone: 'bg-amber-50 text-amber-800 ring-amber-200' },
  { key: 'off_down', label: 'Off-Track Trending Down', tone: 'bg-red-50 text-red-700 ring-red-200' },
];
const STATUS = Object.fromEntries(STATUSES.map((s) => [s.key, s]));
// How the deal is expected to come out, set by hand while it's open. Once it closes, the row keeps what was expected.
const EXPECTATIONS = [
  { key: 'win', label: 'Win', tone: 'bg-emerald-50 text-emerald-800 ring-emerald-200' },
  { key: 'tossup', label: 'Toss-up', tone: 'bg-amber-50 text-amber-800 ring-amber-200' },
  { key: 'loss', label: 'Loss', tone: 'bg-red-50 text-red-700 ring-red-200' },
];
const EXPECTATION = Object.fromEntries(EXPECTATIONS.map((s) => [s.key, s]));
const CLOSED = { label: 'Closed', tone: 'bg-slate-200 text-slate-700 ring-slate-300' };
// Where the deal has got to, shown as the category in place of the stage.
const OUTCOMES = {
  awarded: { label: 'Awarded', tone: 'bg-sky-50 text-sky-800 ring-sky-200' },
  paid: { label: 'Paid', tone: 'bg-emerald-600 text-white ring-emerald-600' },
  closed: { label: 'Closed - Not awarded', tone: 'bg-slate-200 text-slate-700 ring-slate-300' },
};
const UNSET = 'bg-white text-slate-500 ring-slate-300';
/** "18 mo", "5 yr", or the deal's own wording when it can't be read as months. */
const duration = (r) => durationText({ months: r.term_months, text: r.term_text }) || '—';
/** A row's open strategies as status notes for the download: each obstacle with the strategies for getting past it. */
const strategyNotes = (r) => (r.strategies || []).map((o) => ({
  // A blank line between the obstacle and its strategies; none between the strategies.
  body: [o.obstacle && `Obstacle: ${o.obstacle}`, o.strategies.map((s) => `Strategy: ${s}`).join('\n')].filter(Boolean).join('\n\n'), by: 'Open strategy',
})).filter((n) => n.body);

/** The notes a row shows, newest first: the ones picked for it, else its latest. */
const shownNotes = (r) => { const picked = r.notes.filter((n) => r.note_ids.includes(n.id)); return picked.length ? picked : r.notes.slice(0, 1); };
const noteBy = (n) => [n.author && fullName(n.author), stamp(n.created_at)].filter(Boolean).join(' · ');
const closeDate = (iso) => (iso ? shortDate(iso, { month: 'short', day: 'numeric', year: 'numeric' }) : '—');
// Ways to order the table. `dir` is the direction each starts in; rows missing the value sorted on go to the bottom either
// way, and ties go by name. Status runs On-Track down to Off-Track Trending Down, then not set, then Closed.
const STATUS_RANK = { on_track: 0, off_up: 1, off_steady: 2, off_down: 3 };
const EXPECTATION_RANK = { win: 0, tossup: 1, loss: 2 };
const SORTS = {
  name: { label: 'Name', dir: 'asc', of: (r) => r.title.trim().toLowerCase() || null },
  added: { label: 'Date added', dir: 'desc', of: (r) => r.added_at || null },
  close: { label: 'Est. close date', dir: 'asc', of: (r) => r.close_date || null },
  po: { label: 'Est. PO date', dir: 'asc', of: (r) => r.po_date || null },
  value: { label: 'Value', dir: 'desc', of: (r) => (r.value == null ? null : Number(r.value)) },
  status: { label: 'Status', dir: 'asc', of: (r) => (r.closed ? 5 : STATUS_RANK[r.status] ?? 4) },
  expectation: { label: 'Expectation', dir: 'asc', of: (r) => EXPECTATION_RANK[r.expectation] ?? 3 },
};
/** This calendar quarter and the three after it: ["2026 Q4", "2027 Q1", …]. The quarter choice uses the first three. */
function comingQuarters(today = todayIso()) {
  const [y, m] = today.split('-').map(Number);
  const first = y * 4 + Math.floor((m - 1) / 3);
  return [0, 1, 2, 3].map((i) => `${Math.floor((first + i) / 4)} Q${((first + i) % 4) + 1}`);
}
const compareBy = ({ key, dir }) => (a, b) => {
  const x = SORTS[key].of(a);
  const y = SORTS[key].of(b);
  if (x == null || y == null) return ((x == null) - (y == null)) || a.title.localeCompare(b.title);
  const c = typeof x === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { sensitivity: 'base', numeric: true });
  return (dir === 'asc' ? c : -c) || a.title.localeCompare(b.title);
};
const validSort = (v) => !!SORTS[v?.key] && ['asc', 'desc'].includes(v.dir);

/**
 * Close to closing: every pipeline ticket in Under Evaluation or Awarded (not yet paid), plus any added by hand, as a table to walk down. A ticket
 * stays on the list when its deal closes; its category then follows the deal and its status reads Closed. Status notes are C2C notes: written for this list, and kept in each ticket's Strategy pane.
 */
export default function CloseToClosing() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState(null);
  const [importing, setImporting] = useState(false);
  const [anyone, setAnyone] = useState(false); // an admin or BD lead adds from anyone's tickets
  const take = (d) => { setRows(d.rows); setAnyone(!!d.anyone); };
  const { user } = useAuth();
  // The add search finds tickets in this person's purview: the ones they own or direct, or anyone's for an admin or BD lead.
  const purview = useMemo(() => (anyone ? null : (xs) => xs.filter((t) => t.created_by === user.id || t.bd_director_id === user.id)), [anyone, user.id]);
  const load = () => api.get('/c2c').then(take).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (call) => { setError(''); try { take(await call()); } catch (e) { setError(e.message); } };

  const [scope, setScope] = useStoredScope('c2c'); // 'mine': tickets I own, direct or have a priority card on
  const filter = useOwnerTerritoryFilter('c2c'); // account owners and territories, as on the board
  const [q, setQ] = useStored('c2c.q', '', { valid: (v) => typeof v === 'string' });
  const [tags, setTags] = useStoredTags('c2c');
  const [sort, setSort] = useStored('c2c.sort', { key: 'close', dir: 'asc' }, { valid: validSort, legacy: 'kit.c2c.sort' });
  // Status notes are abridged to a few lines each unless this is on: then every note shows in full, on screen and on paper.
  const [fullNotes, setFullNotes] = useStored('c2c.fullNotes', false, { valid: (v) => typeof v === 'boolean' });
  // A column heading sorts by it; clicking the one already sorted on reverses it.
  const sortOn = (key) => setSort(sort.key === key ? { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: SORTS[key].dir });

  // The choices: this quarter, the next, the one after that, and this quarter and the next together.
  const quarters = useMemo(() => {
    const [now, next, after] = comingQuarters();
    return [[now, `${now} (current)`], [next, next], [after, after], [`${now}|${next}`, `${now} + ${next} (next 2)`]];
  }, []);
  // '' for every ticket, or the quarters its est. close date must fall in (joined with |). A kept quarter that has passed is dropped.
  const [quarter, setQuarter] = useStored('c2c.quarter', '', { valid: (v) => quarters.some(([k]) => k === v) });
  const quarterLabel = quarters.find(([k]) => k === quarter)?.[1] || quarter;

  const sorted = useMemo(() => {
    const words = q.trim().toLowerCase();
    return (rows || []).filter((r) => scope === 'all' || r.mine)
      .filter((r) => filter.passes(r.owner?.id, r.territory_id))
      .filter((r) => !words || `${r.title} ${r.organization || ''}`.toLowerCase().includes(words)).filter(byTags(tags))
      .filter((r) => !quarter || quarter.split('|').includes(quarterFor(r.close_date))).sort(compareBy(sort));
  }, [rows, q, tags, sort, quarter, scope, filter.value]); // eslint-disable-line react-hooks/exhaustive-deps
  const listed = useMemo(() => new Set((rows || []).map((r) => r.ticket_id)), [rows]);
  const open = sorted.filter((r) => !r.closed);
  // The value on the table: open deals among the rows showing (a paid or closed deal is no longer possible value), by how
  // they're expected to come out.
  const metrics = useMemo(() => {
    const of = (label, hint, pick) => { const xs = open.filter(pick); return { label, hint, n: xs.length, value: xs.reduce((s, r) => s + (Number(r.value) || 0), 0) }; };
    return [
      of('Total possible value', 'Every open deal showing', () => true),
      of('On-Track & Win', 'Status On-Track and expected to win', (r) => r.status === 'on_track' && r.expectation === 'win'),
      of('Win', 'Expected to win', (r) => r.expectation === 'win'),
      of('Toss-up & Win', 'Expected to win, or a toss-up', (r) => r.expectation === 'win' || r.expectation === 'tossup'),
      of('Toss-up', 'A toss-up', (r) => r.expectation === 'tossup'),
    ];
  }, [sorted]); // eslint-disable-line react-hooks/exhaustive-deps
  // The rollup can be tucked away; the choice is kept on this browser. On paper it always shows.
  const [metricsOpen, setMetricsOpenState] = useState(() => { try { return localStorage.getItem('kit.c2c.metrics') !== 'hidden'; } catch { return true; } });
  const setMetricsOpen = (v) => { setMetricsOpenState(v); try { localStorage.setItem('kit.c2c.metrics', v ? 'shown' : 'hidden'); } catch { /* not kept */ } };
  
  // Downloaded as a PDF, the list is in the order and with the filters the page has now, on portrait sheets.
  const [building, setBuilding] = useState(false);
  const download = async () => {
    setBuilding(true);
    setError('');
    try {
      const { downloadC2cPdf } = await import('../lib/c2cPdf.js');
      await downloadC2cPdf({
        fileName: `Close to closing ${todayIso()}.pdf`,
        date: new Date().toLocaleDateString('en-US', { dateStyle: 'long' }),
        summary: summaryLine, logo: nameOnLight,
        metrics: metrics.map((m) => ({ label: m.label, value: money(m.value), count: `${m.n} ${m.n === 1 ? 'deal' : 'deals'}` })),
        rows: sorted.map((r) => {
          return {
            title: r.title, sub: [r.organization, r.owner && fullName(r.owner)].filter(Boolean).join(' · '),
            value: money(r.value), duration: duration(r), category: OUTCOMES[r.outcome]?.label || r.stage || '—', closeDate: closeDate(r.close_date), poDate: closeDate(r.po_date),
            status: r.closed ? CLOSED.label : STATUS[r.status]?.label || 'Not set',
            expectation: EXPECTATION[r.expectation]?.label || 'Not set',
            notes: [...strategyNotes(r), ...shownNotes(r).map((n) => ({ body: n.body, by: noteBy(n) }))],
          };
        }),
      });
    } catch (e) { setError(`Couldn’t make the PDF: ${e.message}`); } finally { setBuilding(false); }
  };
  // Printed from the browser, the table goes on landscape sheets too.
  useEffect(() => {
    const style = document.createElement('style');
    style.textContent = '@media print { @page { size: letter landscape; margin: 0.4in; } }';
    document.head.appendChild(style);
    return () => style.remove();
  }, []);
  const openTotal = money(sorted.filter((r) => !r.closed).reduce((s, r) => s + (r.value || 0), 0));
  const narrowed = [scope === 'mine' && 'my tickets', filter.value.length && filter.options.filter((o) => filter.value.includes(o.value)).map((o) => o.label).join(', '), q.trim() && `matching “${q.trim()}”`, tags.length && `tagged ${tags.join(', ')}`, quarter && `closing ${quarterLabel.replace(' (current)', '').replace(' (next 2)', '')}`].filter(Boolean);
  const summaryLine = `${sorted.length} ${sorted.length === 1 ? 'opportunity' : 'opportunities'} · ${sorted.filter((r) => !r.closed).length} open · ${openTotal}${narrowed.length ? ` · ${narrowed.join(', ')}` : ''} · sorted by ${SORTS[sort.key].label.toLowerCase()}, ${sort.dir === 'asc' ? 'ascending' : 'descending'}`;

  return (
    <div className="flex h-full flex-col print:block print:h-auto">
      {/* The printed sheet's heading: what's listed, how it's narrowed and ordered, and when it was printed. */}
      <div className="hidden print:mb-3 print:block">
        <div className="flex items-center justify-between gap-4">
          <img src={nameOnLight} alt="Knexus" className="h-5 w-auto" />
          <div className="text-[9px] font-semibold tracking-wide text-brand-700 uppercase">KIT · Close to closing</div>
        </div>
        <div className="mt-3 flex items-baseline justify-between gap-4">
          <h1 className="text-lg font-bold text-slate-900">Close to closing</h1>
          <span className="text-[10px] text-slate-500">Prepared {new Date().toLocaleDateString('en-US', { dateStyle: 'long' })}</span>
        </div>
        <p className="text-[10px] text-slate-600">{summaryLine}</p>
      </div>
      <PipelineHeader title="Close to closing" subtitle="Every ticket in Under Evaluation or Awarded, plus any you add or import. A ticket stays here when its deal closes, unless you take it off."
        scope={scope} onScope={setScope}
        add={<>
          <AddExistingButton title="Add a ticket to Close to closing" skip={listed} refine={purview} onPick={(t) => run(() => api.post('/c2c', { ticket_id: t.id }))} />
          <button type="button" className="btn h-[38px] py-0" onClick={() => setImporting(true)} title="Pick from your Proposal, Under Evaluation and Awarded tickets, or search all of your tickets"><ListPlus size={15} /> Import</button>
        </>}
        search={{ value: q, onChange: setQ }}
        filter={{ options: filter.options, value: filter.value, onChange: filter.setValue }} tags={tags} onTags={setTags}
        sort={{ options: Object.entries(SORTS).map(([k, o]) => [k, o.label]), value: sort.key, onChange: (k) => setSort({ key: k, dir: SORTS[k].dir }),
          dir: sort.dir, onDir: () => setSort({ ...sort, dir: sort.dir === 'asc' ? 'desc' : 'asc' }) }}
        extra={<>
          <select className="input h-[38px] w-60 py-0" aria-label="Show tickets expected to close in" title="Narrow the list by est. close date" value={quarter} onChange={(e) => setQuarter(e.target.value)}>
            <option value="">All close dates</option>
            {quarters.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
          <button type="button" className="btn h-[38px] py-0" onClick={() => setFullNotes(!fullNotes)} aria-pressed={fullNotes}
            title={fullNotes ? 'Shorten each status note to a few lines' : 'Show every status note in full'}>
            {fullNotes ? <ChevronsDownUp size={15} /> : <ChevronsUpDown size={15} />} {fullNotes ? 'Abridge notes' : 'See all notes'}
          </button>
          <button type="button" className="btn h-[38px] py-0" onClick={download} disabled={!rows || building} title="Download the list as a PDF, as it's ordered and narrowed now">
            {building ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />} Download
          </button>
          {rows && <span className="text-sm text-slate-500">{open.length} open · <span className="font-medium text-emerald-700 tabular-nums">{money(open.reduce((s, r) => s + (r.value || 0), 0))}</span></span>}
          {error && <span className="rounded-md bg-red-50 px-3 py-1.5 text-sm text-red-700">{error}</span>}
        </>} />

      <div className="min-h-0 flex-1 overflow-auto bg-slate-50 p-6 print:overflow-visible print:bg-white print:p-0">
        {rows && (
          <button type="button" onClick={() => setMetricsOpen(!metricsOpen)} aria-expanded={metricsOpen}
            className="mb-2 flex items-center gap-1 text-xs font-semibold tracking-wide text-slate-500 uppercase hover:text-slate-800 print:hidden">
            {metricsOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Value rollup
            {!metricsOpen && <span className="ml-1 font-medium tracking-normal text-emerald-700 normal-case tabular-nums">{money(metrics[0].value)} possible</span>}
          </button>
        )}
        {rows && (
          <dl className={`mb-4 grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5 print:mb-2 print:grid print:grid-cols-5 print:gap-1.5 ${metricsOpen ? 'grid' : 'hidden'}`} aria-label="Value of the open deals showing">
            {metrics.map((m) => (
              <div key={m.label} title={`${m.hint}. Open deals among the rows showing now.`} className="rounded-xl border border-slate-200 bg-white px-4 py-3 print:rounded-md print:px-2 print:py-1">
                <dt className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase print:text-[7px]">{m.label}</dt>
                <dd className="mt-0.5 text-lg font-semibold text-emerald-700 tabular-nums print:text-[10px]">{money(m.value)}</dd>
                <dd className="text-xs text-slate-500 print:text-[7px]">{m.n} {m.n === 1 ? 'deal' : 'deals'}</dd>
              </div>
            ))}
          </dl>
        )}
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white print:overflow-visible print:rounded-none print:border-0">
          <table className="w-full min-w-[72rem] table-fixed divide-y divide-slate-100 text-left text-sm print:min-w-0 print:divide-slate-300 print:text-[10px]">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold tracking-wide text-slate-500 uppercase print:border-slate-400 print:text-[8px]">
              <tr>
                <th className="px-4 py-2.5 print:px-1.5 print:py-1"><SortHead k="name" sort={sort} onSort={sortOn}>Opportunity</SortHead></th>
                <th className="w-28 px-3 py-2.5 text-right print:w-[9%] print:px-1.5 print:py-1"><SortHead k="value" sort={sort} onSort={sortOn}>Value</SortHead></th>
                <th className="w-24 px-3 py-2.5 print:w-[7%] print:px-1.5 print:py-1">Duration</th>
                <th className="w-36 px-3 py-2.5 print:w-[11%] print:px-1.5 print:py-1">Category</th>
                <th className="w-36 px-3 py-2.5 whitespace-nowrap print:w-[10%] print:px-1.5 print:py-1"><SortHead k="close" sort={sort} onSort={sortOn}>Est. Close Date</SortHead></th>
                <th className="w-36 px-3 py-2.5 whitespace-nowrap print:w-[10%] print:px-1.5 print:py-1"><SortHead k="po" sort={sort} onSort={sortOn}>Est. PO Date</SortHead></th>
                <th className="w-52 px-3 py-2.5 print:w-[13%] print:px-1.5 print:py-1"><SortHead k="status" sort={sort} onSort={sortOn}>Status</SortHead></th>
                <th className="w-32 px-3 py-2.5 print:w-[8%] print:px-1.5 print:py-1"><SortHead k="expectation" sort={sort} onSort={sortOn}>Expectation</SortHead></th>
                <th className="w-9 print:hidden" />
              </tr>
            </thead>
            {/* Each opportunity is a body of its own: its row of columns, then its status note across the full width below. */}
            <tbody>
              {rows === null && <tr><td colSpan={9} className="px-4 py-8 text-center text-slate-400">Loading…</td></tr>}
              {rows?.length === 0 && <tr><td colSpan={9} className="px-4 py-8 text-center text-slate-400">Nothing is in Under Evaluation or Awarded yet. Add a ticket with the search above.</td></tr>}
              {rows?.length > 0 && !sorted.length && <tr><td colSpan={9} className="px-4 py-8 text-center text-slate-400">No tickets on the list match.</td></tr>}
            </tbody>
            {sorted.map((r) => (
              <Row key={r.ticket_id} row={r} selected={openId === r.ticket_id} onOpen={() => setOpenId(r.ticket_id)} run={run} fullNotes={fullNotes} />
            ))}
          </table>
        </div>
      </div>

      {importing && <ImportDialog onClose={() => setImporting(false)} onDone={(d) => { take(d); setImporting(false); }} />}

      {/* A row opens on the ticket's Strategy section alone: its open strategies are part of the status note, and its C2C Notes tab holds
          every C2C note, where the ones the row shows are picked. The chevrons bring the ticket's own pane out. */}
      <div className="print:hidden">
      {openId && <TicketTimeline key={openId} ticketId={openId} initialTool="strategy" drawerOnly onClose={() => { setOpenId(null); load(); }} onChanged={load} />}
      </div>
    </div>
  );
}

const STAGE_TONE = { 'Under Evaluation': 'bg-indigo-50 text-indigo-800 ring-indigo-200', Proposal: 'bg-sky-50 text-sky-800 ring-sky-200' };

/**
 * The import: the Proposal, Under Evaluation and Awarded tickets of the person looking (anyone's, for an admin or a BD lead) as one
 * list to tick. Ticked tickets are on Close to closing; saving adds the newly ticked and takes the unticked off.
 */
function ImportDialog({ onClose, onDone }) {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [who, setWho] = useState('all');
  const [q, setQ] = useState(''); // typed, it finds any of the person's tickets, whatever stage they're in
  const [on, setOn] = useState(() => new Set()); // ticket ids ticked
  useEffect(() => {
    api.get('/c2c/import').then((d) => {
      setData(d);
      setOn(new Set(d.tickets.filter((t) => t.on_list).map((t) => t.ticket_id)));
      if (d.anyone && d.tickets.some((t) => t.offered && (t.owner?.id === user.id || t.director?.id === user.id))) setWho(String(user.id));
    }).catch((e) => setError(e.message));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const key = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);

  const tickets = data?.tickets || [];
  // Whose tickets to show: everyone who owns or directs one on offer.
  const people = useMemo(() => {
    const byId = new Map();
    tickets.forEach((t) => [t.owner, t.director].forEach((p) => p && byId.set(p.id, p)));
    return [...byId.values()].sort((a, b) => fullName(a).localeCompare(fullName(b), undefined, { sensitivity: 'base' }));
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  const words = q.trim().toLowerCase();
  const rank = (t) => (!t.offered ? 3 : t.stage === 'Awarded' ? 0 : t.stage === 'Under Evaluation' ? 1 : 2);
  // Nothing typed: the Proposal, Under Evaluation and Awarded tickets (and any ticked or unticked here). Typed: any ticket that matches.
  const shown = useMemo(() => tickets.filter((t) => who === 'all' || t.owner?.id === Number(who) || t.director?.id === Number(who))
    .filter((t) => (words ? `${t.title} ${t.organization || ''}`.toLowerCase().includes(words) : t.offered || on.has(t.ticket_id) !== t.on_list))
    .sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })), [data, who, words, on]); // eslint-disable-line react-hooks/exhaustive-deps
  const add = tickets.filter((t) => !t.on_list && on.has(t.ticket_id));
  const hide = tickets.filter((t) => t.on_list && !on.has(t.ticket_id));
  const allOn = shown.length > 0 && shown.every((t) => on.has(t.ticket_id));
  const toggle = (id) => setOn((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });
  const toggleAll = () => setOn((s) => { const n = new Set(s); shown.forEach((t) => (allOn ? n.delete(t.ticket_id) : n.add(t.ticket_id))); return n; });
  const save = async () => {
    setSaving(true);
    setError('');
    try { onDone(await api.post('/c2c/import', { add: add.map((t) => t.ticket_id), hide: hide.map((t) => t.ticket_id) })); }
    catch (e) { setError(e.message); setSaving(false); }
  };
  const changes = [add.length && `${add.length} to add`, hide.length && `${hide.length} to take off`].filter(Boolean).join(' · ');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/30 p-4 print:hidden" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-xl bg-white shadow-xl" role="dialog" aria-label="Import tickets to Close to closing">
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900">Import tickets</h2>
            <p className="mt-0.5 text-sm text-slate-500">{data?.anyone ? 'Open' : 'Your open'} tickets in Proposal, Under Evaluation and Awarded. Search to find {data?.anyone ? 'any ticket' : 'any of your tickets'} in another stage. Ticked ones are on Close to closing; untick one to leave it off.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X size={18} /></button>
        </div>
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 bg-slate-50 px-5 py-2.5 text-sm">
          <label className="flex cursor-pointer items-center gap-2 font-medium text-slate-700">
            <input type="checkbox" checked={allOn} disabled={!shown.length} onChange={toggleAll} /> Select all
          </label>
          <input className="input ml-auto h-8 w-64 py-0" placeholder="Search all stages by opportunity or org…" aria-label="Search tickets in any stage" value={q} onChange={(e) => setQ(e.target.value)} />
          {data?.anyone && (
            <select className="input h-8 w-56 py-0" aria-label="Whose tickets to show" value={who} onChange={(e) => setWho(e.target.value)}>
              <option value="all">Everyone’s tickets</option>
              {people.map((p) => <option key={p.id} value={p.id}>{fullName(p)}{p.id === user.id ? ' (me)' : ''}</option>)}
            </select>
          )}
        </div>
        <ul className="min-h-0 flex-1 divide-y divide-slate-100 overflow-y-auto">
          {!data && !error && <li className="px-5 py-8 text-center text-sm text-slate-400">Loading…</li>}
          {data && !shown.length && <li className="px-5 py-8 text-center text-sm text-slate-400">{words ? 'No tickets match.' : data.anyone ? 'No open tickets are in Proposal, Under Evaluation or Awarded.' : 'You have no open tickets in Proposal, Under Evaluation or Awarded.'}</li>}
          {shown.map((t) => (
            <li key={t.ticket_id}>
              <label className={`flex cursor-pointer items-center gap-3 px-5 py-2.5 ${on.has(t.ticket_id) ? 'bg-brand-50/50' : 'hover:bg-slate-50'}`}>
                <input type="checkbox" checked={on.has(t.ticket_id)} onChange={() => toggle(t.ticket_id)} aria-label={`Include ${t.title}`} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold text-slate-900">{t.title}</div>
                  <div className="truncate text-xs text-slate-500">{[t.organization, t.owner && fullName(t.owner), t.close_date && `Est. close ${closeDate(t.close_date)}`].filter(Boolean).join(' · ')}</div>
                </div>
                <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${OUTCOMES[t.outcome]?.tone || STAGE_TONE[t.stage] || 'bg-slate-50 text-slate-600 ring-slate-200'}`} title={!t.outcome && t.stage_name !== t.stage ? `In ${t.stage_name}` : undefined}>{OUTCOMES[t.outcome]?.label || t.stage || 'No stage'}</span>
                <span className="w-24 shrink-0 text-right text-sm font-medium text-emerald-700 tabular-nums">{money(t.value)}</span>
              </label>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-slate-200 px-5 py-3">
          {error && <span className="mr-auto rounded-md bg-red-50 px-3 py-1.5 text-sm text-red-700">{error}</span>}
          <span className="text-sm text-slate-500">{changes || 'No changes'}</span>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn-primary" onClick={save} disabled={saving || !changes}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </div>
  );
}

/** A column heading that sorts the table by its column, with an arrow while it's the one sorted on. */
function SortHead({ k, sort, onSort, children }) {
  const on = sort.key === k;
  return (
    <button type="button" onClick={() => onSort(k)} title={`Sort by ${SORTS[k].label.toLowerCase()}`}
      className={`inline-flex items-center gap-1 tracking-wide uppercase hover:text-slate-800 ${on ? 'text-slate-800' : ''}`}>
      {children}{on && (sort.dir === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
    </button>
  );
}

function Row({ row: r, selected, onOpen, run, fullNotes }) {
  const status = r.closed ? CLOSED : STATUS[r.status];
  const outcome = OUTCOMES[r.outcome];
  const expectation = EXPECTATION[r.expectation];
  const stop = (e) => e.stopPropagation();
  return (
    <tbody className={`transition print:break-inside-avoid ${selected ? 'bg-brand-50/60' : 'hover:bg-slate-50'}`}>
    <tr onClick={onOpen} className="cursor-pointer align-top">
      <td className="px-4 py-3 print:px-1.5 print:py-1.5">
        <button type="button" className="text-left font-semibold text-slate-900 hover:text-brand-700">{r.title}</button>
        <div className="mt-0.5 text-xs text-slate-500 print:text-[8px]">{[r.organization, r.owner && fullName(r.owner)].filter(Boolean).join(' · ')}</div>
        <LabelList card labels={r.labels} unq={r.unq} qualified={r.qualified} marketing={r.marketing} className="mt-1.5 print:mt-1 print:origin-top-left print:scale-[0.8]" />
      </td>
      <td className="px-3 py-3 print:px-1.5 print:py-1.5 text-right font-medium whitespace-nowrap text-emerald-700 tabular-nums">{money(r.value)}</td>
      <td className="px-3 py-3 print:px-1.5 print:py-1.5 text-slate-700" onClick={r.can_edit ? stop : undefined}><Duration row={r} run={run} /></td>
      <td className="px-3 py-3 print:px-1.5 print:py-1.5 text-slate-700">
        {outcome ? <span className={`inline-block rounded-full px-2.5 py-1 text-xs font-semibold ring-1 print:px-1.5 print:py-0.5 print:text-[8px] ${outcome.tone}`} title={r.outcome === 'awarded' ? undefined : `Was in ${r.stage}`}>{outcome.label}</span> : r.stage || '—'}
      </td>
      <td className="px-3 py-3 print:px-1.5 print:py-1.5 whitespace-nowrap text-slate-700" onClick={r.can_edit ? stop : undefined}><CloseDate row={r} run={run} /></td>
      <td className="px-3 py-3 print:px-1.5 print:py-1.5 whitespace-nowrap text-slate-700" onClick={r.can_edit ? stop : undefined}><CloseDate row={r} run={run} field="po_date" /></td>
      <td className="px-3 py-3 print:px-1.5 print:py-1.5" onClick={stop}>
        {/* On paper, and for anyone who can't set it, the status is a plain pill. */}
        <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ring-1 print:inline-block print:px-1.5 print:py-0.5 print:text-[8px] ${r.closed || !r.can_edit ? 'inline-block whitespace-nowrap' : 'hidden'} ${status?.tone || UNSET}`}
          title={r.closed ? 'The deal is closed' : 'Only the ticket’s owner or an admin sets the status'}>{status?.label || 'Not set'}</span>
        {!r.closed && r.can_edit && (
          <select aria-label={`Status of ${r.title}`} value={r.status || ''}
            onChange={(e) => run(() => api.put(`/c2c/${r.ticket_id}`, { status: e.target.value || null }))}
            className={`max-w-full cursor-pointer rounded-full border-0 py-1 pr-7 pl-2.5 text-xs font-semibold ring-1 print:hidden ${status?.tone || UNSET}`}>
            <option value="">Not set</option>
            {STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
        )}
      </td>
      <td className="px-3 py-3 print:px-1.5 print:py-1.5" onClick={stop}>
        {/* As with the status: a plain pill on paper, on a closed deal, and for anyone who can't set it. */}
        <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ring-1 print:inline-block print:px-1.5 print:py-0.5 print:text-[8px] ${r.closed || !r.can_edit ? 'inline-block whitespace-nowrap' : 'hidden'} ${expectation?.tone || UNSET}`}
          title={r.closed ? 'The deal is closed: this is what was expected' : 'Only the ticket’s owner or an admin sets the expectation'}>{expectation?.label || 'Not set'}</span>
        {!r.closed && r.can_edit && (
          <select aria-label={`Expectation for ${r.title}`} value={r.expectation || ''}
            onChange={(e) => run(() => api.put(`/c2c/${r.ticket_id}`, { expectation: e.target.value || null }))}
            className={`max-w-full cursor-pointer rounded-full border-0 py-1 pr-7 pl-2.5 text-xs font-semibold ring-1 print:hidden ${expectation?.tone || UNSET}`}>
            <option value="">Not set</option>
            {EXPECTATIONS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
        )}
      </td>
      <td className="py-3 pr-2 print:hidden" onClick={stop}>
        <button type="button" aria-label={`Take ${r.title} off the list`} title="Take off this list"
          onClick={() => confirm(`Take “${r.title}” off Close to closing? The ticket itself isn’t changed. It comes back if it moves into a stage that belongs here, or if you add it again.`) && run(() => api.del(`/c2c/${r.ticket_id}`))}
          className="rounded p-1 text-slate-300 hover:bg-slate-100 hover:text-slate-600"><X size={14} /></button>
      </td>
    </tr>
    {/* The status note, under the row it belongs to. */}
    <tr>
      <td colSpan={9} className="px-4 pt-0 pb-3 print:px-1.5 print:pb-1.5">
        <div className="flex gap-3 rounded-r-md border-l-2 border-blue-200 bg-blue-50 py-2 pr-3 pl-3 print:gap-2 print:rounded-none print:border-slate-200 print:bg-transparent print:py-0 print:pr-0 print:pl-2">
          <div className="w-24 shrink-0 pt-0.5 text-[11px] font-semibold tracking-wide text-slate-400 uppercase print:w-16 print:text-[7px]">Status note</div>
          <div className="min-w-0 flex-1"><Notes row={r} run={run} full={fullNotes} /></div>
        </div>
      </td>
    </tr>
    </tbody>
  );
}

/**
 * Text abridged to a few lines, with a caret after it when some of it is cut off: the caret opens the text in full and
 * closes it again. With `full` (the page set to show every note) it's all there and there's no caret. `dep` is the text,
 * so a change to it is measured again; `wrap` puts the text inside something else (a note's edit button).
 */
function Abridged({ full, dep, className = '', wrap = (inner) => inner, children }) {
  const ref = useRef(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || full || open) return undefined;
    const check = () => setCut(el.scrollHeight > el.clientHeight + 1);
    check();
    const seen = new ResizeObserver(check); // the column got wider or narrower
    seen.observe(el);
    return () => seen.disconnect();
  }, [full, open, dep]);
  const whole = full || open;
  return (
    <>
      {wrap(<span ref={ref} className={`${whole ? 'block' : 'line-clamp-4 print:line-clamp-6'} ${className}`}>{children}</span>)}
      {!full && (cut || open) && (
        <button type="button" onClick={(e) => { e.stopPropagation(); setOpen(!open); }} aria-expanded={open}
          aria-label={open ? 'Shorten this note' : 'Show all of this note'} title={open ? 'Shorten' : 'Show all of it'}
          className="mt-0.5 flex h-4 w-6 items-center justify-center rounded text-brand-700 hover:bg-white hover:ring-1 hover:ring-slate-300 print:hidden">
          {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
      )}
    </>
  );
}

/**
 * A row's status note: the ticket's open strategies (each obstacle still in the way, with the strategies for getting past it,
 * from the ticket's Strategy section), then its latest C2C note, unless one or more are picked in the Strategy pane's C2C Notes tab. C2C notes are
 * their own thing, apart from the ticket's comments and notes, and are written right here: Add note opens a box and sending it adds one, which becomes the row's status note
 * (it joins the picked ones when some are picked). A click on a note you wrote edits it.
 */
function Notes({ row: r, run, full }) {
  const [editing, setEditing] = useState(null); // null, 'new', or the id of the note being edited
  const shown = shownNotes(r);
  const strategies = r.strategies || [];
  // A note that doesn't save stays in its box with the reason; one that does closes it and the list reloads.
  const add = async (body) => { await api.post(`/c2c/notes/${r.ticket_id}`, { body }); setEditing(null); run(() => api.get('/c2c')); };
  const edit = async (id, body) => { await api.put(`/c2c/notes/${id}`, { body }); setEditing(null); run(() => api.get('/c2c')); };
  const remove = (n) => confirm('Delete this C2C note? It can’t be brought back.') && run(async () => { await api.del(`/c2c/notes/${n.id}`); return api.get('/c2c'); });
  const text = 'text-sm break-words whitespace-pre-wrap text-slate-700 print:text-[9px]';
  return (
    <div className="space-y-2.5 print:space-y-1.5">
      {editing === 'new' && <NoteBox onSave={add} onCancel={() => setEditing(null)} label={`New status note on ${r.title}`} />}
      {strategies.map((o) => (
        <div key={o.id} className={text}>
          {/* The obstacle, a space, then its strategies one under the other with no space between them. */}
          {o.obstacle && <div title="An obstacle still open in the ticket’s Strategy section"><span className="font-semibold text-slate-900">Obstacle:</span> {o.obstacle}</div>}
          <div className={o.obstacle ? 'mt-2 print:mt-1' : ''}>
            {o.strategies.map((s, i) => <Abridged key={i} full={full} dep={s}><span className="font-semibold text-slate-900">Strategy:</span> {s}</Abridged>)}
            {!o.strategies.length && <div className="text-slate-400">No strategy yet</div>}
          </div>
        </div>
      ))}
      {!shown.length && !strategies.length && editing !== 'new' && <div className="hidden text-sm text-slate-400 print:block print:text-[9px]">No notes yet</div>}
      {shown.map((n) => (editing === n.id
        ? <NoteBox key={n.id} initial={n.body} onSave={(body) => edit(n.id, body)} onCancel={() => setEditing(null)} label="Edit your note" />
        : (
          <div key={n.id} className="space-y-1">
            {n.mine
              ? <Abridged full={full} dep={n.body} wrap={(inner) => (
                  <button type="button" onClick={() => setEditing(n.id)} title="Click to edit your note"
                    className={`-mx-1.5 block w-[calc(100%+0.75rem)] rounded px-1.5 py-0.5 text-left hover:bg-white hover:ring-1 hover:ring-slate-300 print:mx-0 print:w-full print:p-0 ${text}`}>
                    {inner}
                  </button>
                )}><MentionText text={n.body} /></Abridged>
              : <Abridged full={full} dep={n.body} className={text}><MentionText text={n.body} /></Abridged>}
            <div className="flex items-center gap-2 text-[11px] text-slate-400 print:text-[7px] print:text-slate-500">
              <span>{[noteBy(n), n.updated_at && 'edited'].filter(Boolean).join(' · ')}</span>
              {n.can_delete && (
                <button type="button" onClick={() => remove(n)} aria-label="Delete this C2C note" title="Delete this note"
                  className="rounded p-0.5 text-slate-400 hover:bg-white hover:text-red-600 print:hidden"><Trash2 size={12} /></button>
              )}
            </div>
          </div>
        )))}
      {editing !== 'new' && (
        <button type="button" onClick={() => setEditing('new')} className="flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline print:hidden">
          <Plus size={12} /> {r.notes.length ? 'Add note' : 'Add a note'}
        </button>
      )}
    </div>
  );
}

/**
 * A date on the ticket its owner (or an admin) clicks, or the dash where one would be, to set: the est. close date (the
 * ticket's projected close date), or with `field` po_date the est. PO date (its projected PO date). It saves to the ticket.
 */
function CloseDate({ row: r, run, field = 'close_date' }) {
  const [value, setValue] = useState(null); // null: not editing
  const date = r[field];
  const what = field === 'po_date' ? 'est. PO date' : 'est. close date';
  if (!r.can_edit) return closeDate(date);
  const save = () => {
    const next = value;
    setValue(null);
    if (next === (date || '') || (next && !/^\d{4}-\d{2}-\d{2}$/.test(next))) return;
    run(async () => { await api.put(`/tickets/${r.ticket_id}/assignment`, { [field === 'po_date' ? 'po_date' : 'projected_win_date']: next || null }); return api.get('/c2c'); });
  };
  if (value === null) {
    return (
      <button type="button" onClick={() => setValue(date || '')} title={`Click to set the ${what}: it saves to the ticket`}
        className="-mx-1.5 w-full rounded px-1.5 py-0.5 text-left hover:bg-white hover:ring-1 hover:ring-slate-300">{closeDate(date)}</button>
    );
  }
  return (
    <input autoFocus type="date" className="input -mx-1.5 h-7 w-[calc(100%+0.75rem)] px-1.5 py-0 text-sm print:hidden" value={value} aria-label={`${what[0].toUpperCase()}${what.slice(1)} of ${r.title}`}
      onChange={(e) => setValue(e.target.value)} onBlur={save}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setValue(null); }} />
  );
}

/** The contract's length. Its owner (or an admin) clicks to type it, as on the deal: "12 months", "1 base + 4 option years". It saves to the ticket. */
function Duration({ row: r, run }) {
  const [text, setText] = useState(null); // null: not editing
  if (!r.can_edit) return <span title={r.term_text || undefined}>{duration(r)}</span>;
  const save = () => {
    const next = text.trim();
    setText(null);
    if (next !== (r.term_text || '')) run(() => api.put(`/c2c/${r.ticket_id}`, { duration: next }));
  };
  if (text === null) {
    return (
      <button type="button" onClick={() => setText(r.term_text || '')} title={`${r.term_text ? `${r.term_text}. ` : ''}Click to edit: it saves to the ticket`}
        className="-mx-1.5 w-full rounded px-1.5 py-0.5 text-left hover:bg-white hover:ring-1 hover:ring-slate-300">{duration(r)}</button>
    );
  }
  return (
    <input autoFocus className="input -mx-1.5 h-7 w-[calc(100%+0.75rem)] px-1.5 py-0 text-sm" value={text} placeholder="e.g. 12 months" aria-label={`Duration of ${r.title}`}
      onChange={(e) => setText(e.target.value)} onBlur={save}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setText(null); }} />
  );
}
