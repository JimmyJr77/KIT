import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { StickyNote, FileText, Ticket, Upload, Loader2, Download, MessageSquarePlus, Pencil, ChevronRight, CalendarDays, CalendarCheck, Archive, RotateCcw, Mail, Pin, ExternalLink, Trash2, Trophy, XCircle, Undo2, BriefcaseBusiness, Workflow, ArrowLeft, Megaphone, UserPlus, Flag, ChevronDown } from 'lucide-react';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { fullName, stamp, fullStamp, shortDate, ticketKind } from '../lib/format.js';
import { usd } from '../lib/travelCalc.js';
import Avatar from '../components/Avatar.jsx';
import SidePanel from '../components/SidePanel.jsx';
import { TicketLabels, tagName } from '../components/Labels.jsx';
import MentionTextarea, { MentionText } from '../components/MentionTextarea.jsx';
import { ReplyBox } from './CommentPanel.jsx';
import { PlanRail, PlanDrawer, TicketAccess, ViewOnlyNote } from './TicketPlanning.jsx';
import { canEditTicket } from '../lib/ticketAccess.js';
import TicketDetailsBox from './TicketDetailsBox.jsx';
import ProcessTimeline from '../components/ProcessTimeline.jsx';
import { nextGate, milestoneOf } from '../lib/process.js';
import { QuickActivity } from './TicketActivities.jsx';
import LinkText from '../components/LinkText.jsx';

const FILTERS = [
  ['all', 'Everything', () => true],
  ['activity', 'Activities', (e) => e.type === 'activity' || !!e.comment?.about],
  ['talk', 'Comments & notes', (e) => e.type === 'comment'],
  ['file', 'Documents', (e) => e.type === 'file'],
  ['email', 'Emails', (e) => e.type === 'email'],
];
// A review gate, or a staffing event still open, in a pipeline ticket's process box.
const PROCESS_BUTTON = 'inline-flex items-center gap-1.5 rounded-md bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-900 ring-1 ring-amber-400 transition hover:bg-amber-200 disabled:opacity-60';
const SAVE_KEY = /Mac|iP(hone|ad)/.test(navigator.platform) ? '⌘↵' : 'Ctrl+↵';
const bytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const eventKey = (e) => `${e.type}-${e.activity?.id ?? e.comment?.id ?? e.file?.id ?? e.email?.id ?? 0}`;

/**
 * Right-hand pane with everything that has happened on a master ticket, newest first.
 * `focus` ("c-12" for a comment) scrolls to and highlights one item; `activityId` opens that activity in the Activity pane;
 * `initialTool` opens the pane on one of its tools (strategy, process…). A pipeline ticket's Process view opens over the pane
 * and closing it returns here. `notePick` ({ shownIds, pickedIds, onPick }), from the Close to closing list, lets a comment or
 * note be picked as the one the ticket's row shows there, and outlines the one showing. `stepId` opens the Staffing events
 * pane on that event (from the SSAC list). `drawerOnly` (the SSAC list, and Close to closing with `initialTool`) opens with just that pane and the menu bar: the
 * ticket's own pane is tucked away until the chevrons at the foot of the menu bar bring it out, and they tuck it back.
 */
export default function TicketTimeline({ ticketId, focus, activityId, initialTool = null, stepId = null, startStaffing = false, drawerOnly = false, onClose, onChanged, notePick = null }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [tool, setTool] = useState(activityId !== undefined ? 'activities' : stepId || startStaffing ? 'process' : initialTool); // a pane off the left edge
  const [openStep, setOpenStep] = useState(stepId); // the staffing event the Staffing events pane opens on
  const [staffing, setStaffing] = useState(startStaffing); // opened from Staff Ticket: the new-event form is put forward
  const [openActivity, setOpenActivity] = useState(activityId ?? null); // the activity the Activity pane opens on
  const [mainHidden, setMainHidden] = useState(drawerOnly && !!(stepId || startStaffing || initialTool)); // only the tool's pane is showing
  const [processOpen, setProcessOpen] = useState(false);
  const [processKey, setProcessKey] = useState(0);
  const [detailsOpen, setDetailsOpen] = useState(false); // the Details box in a pipeline ticket's header
  const [detailsEditing, setDetailsEditing] = useState(false);
  const editDetails = () => { setDetailsOpen(true); setDetailsEditing(true); };
  const toolDirty = useRef(false);
  const setToolDirty = (v) => { toolDirty.current = v; };
  const leaveTool = () => !toolDirty.current || confirm('You have unsaved changes. Discard them?');
  const switchTool = (next) => { if (leaveTool()) { toolDirty.current = false; setOpenActivity(null); setOpenStep(null); setStaffing(false); setTool(next); } };
  const showActivity = (id) => { if (leaveTool()) { toolDirty.current = false; setOpenActivity(id); setTool('activities'); } };
  const showTool = (next) => { if (leaveTool()) { toolDirty.current = false; setOpenActivity(null); setOpenStep(null); setStaffing(false); setTool(next); } };
  const staffTicket = () => { if (leaveTool()) { toolDirty.current = false; setOpenActivity(null); setOpenStep(null); setStaffing(true); setTool('process'); } };
  const close = () => { if (leaveTool()) onClose(); };
  // The ticket's next review gate: opens its staffing event (the open one, else the latest, else a new one with no due
  // date) expanded in the Staffing events pane, with the ticket's own pane tucked away.
  const [gateBusy, setGateBusy] = useState(false);
  /** Open one staffing event expanded in the Staffing events pane, with the ticket's own pane tucked away. */
  const showEvent = (id) => { toolDirty.current = false; setOpenActivity(null); setStaffing(false); setOpenStep(id); setTool('process'); setMainHidden(true); };
  const openEvent = (id) => { if (leaveTool()) showEvent(id); };
  const openGate = async (type, canStaff) => {
    if (gateBusy || !leaveTool()) return;
    setGateBusy(true);
    setError('');
    try {
      const mine = (await api.get(`/tickets/${ticketId}/process`)).steps.filter((s) => s.step_type === type);
      let id = (mine.find((s) => !s.done) || mine[mine.length - 1])?.id;
      if (!id) {
        if (!canStaff) throw new Error(`No ${type} yet. Only the ticket’s owner (or an admin) can start one.`);
        id = (await api.post(`/tickets/${ticketId}/process`, { step_type: type })).id;
        refresh();
      }
      showEvent(id);
    } catch (e) {
      setError(e.message);
    } finally {
      setGateBusy(false);
    }
  };
  // With the ticket's pane tucked away there's nothing behind a tool: turning it off in the menu bar brings the ticket back.
  // Closing the tool does too, except from the SSAC list (which opens on the tool alone), where it closes the lot.
  const pickTool = (next) => { if (!next && mainHidden) setMainHidden(false); switchTool(next); };
  const closeTool = () => { if (mainHidden && drawerOnly) return close(); if (!leaveTool()) return; toolDirty.current = false; setMainHidden(false); switchTool(null); };
  const load = () => api.get(`/tickets/${ticketId}/timeline`).then(setData).catch((e) => setError(e.message));
  useEffect(() => { load(); }, [ticketId]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = () => { load(); onChanged?.(); setProcessKey((k) => k + 1); };
  // The ticket's staffing events, for the open ones' buttons in the process box: read again whenever the ticket changes.
  const [steps, setSteps] = useState([]);
  useEffect(() => { api.get(`/tickets/${ticketId}/process`).then((d) => setSteps(d.steps)).catch(() => setSteps([])); }, [ticketId, processKey]);

  // Bring the linked comment or note into view once, with a brief highlight.
  const focused = useRef(false);
  useEffect(() => {
    if (!data || !focus || focused.current) return;
    focused.current = true;
    const el = document.getElementById(`tl-${focus}`);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.add('ring-2', 'ring-brand-500', 'ring-offset-2');
    setTimeout(() => el.classList.remove('ring-2', 'ring-brand-500', 'ring-offset-2'), 2500);
  }, [data, focus]);

  const t = data?.ticket;
  const { user } = useAuth();
  const canEdit = canEditTicket(user, t);
  const access = { readOnly: !!t && !canEdit, ownerName: t?.owner_name ?? null };
  const isBid = t?.ticket_type === 'bid';
  const marketingButton = t && (
    <button type="button" className="btn px-2.5 py-1 text-xs" onClick={() => showTool('marketing')}
      title={isBid ? 'Request marketing support or associate an event with this ticket' : 'Marketing requests for this ticket'}><Megaphone size={13} /> Marketing</button>
  );
  // The next review gate always has its button (the Final Gate Review on every Qualified and Capture ticket, started or not);
  // every other staffing event still open has one beside it.
  const gate = t?.ticket_type === 'bid' && t.deal_status === 'open' ? nextGate(t.report_stage || t.pipeline_status) : null;
  const openSteps = steps.filter((s) => !s.done && s.step_type !== gate?.type);

  return (
    <TicketAccess.Provider value={access}>
    <SidePanel wide onClose={close} title={t ? <TicketName ticket={t} canEdit={canEdit && t.ticket_type !== 'account' && !detailsEditing} onChanged={refresh} onEdit={isBid ? editDetails : null} /> : 'Loading…'}
      onEscape={processOpen ? () => setProcessOpen(false) : tool ? closeTool : detailsEditing ? () => setDetailsEditing(false) : close}
      headerActions={isBid && (
        <button type="button" className="btn-ghost p-1.5" aria-expanded={detailsOpen} title={detailsOpen ? 'Hide details' : 'Show details'} aria-label={detailsOpen ? 'Hide details' : 'Show details'}
          onClick={() => { if (detailsOpen && detailsEditing && !confirm('Close Details without saving your changes?')) return; setDetailsEditing(false); setDetailsOpen(!detailsOpen); }}>
          <ChevronDown size={18} className={`transition-transform ${detailsOpen ? 'rotate-180' : ''}`} />
        </button>
      )}
      headerBox={isBid && detailsOpen && (
        <TicketDetailsBox ticket={t} editing={detailsEditing} canEdit={canEdit} reloadKey={data} onEdit={editDetails} onDone={() => setDetailsEditing(false)} onChanged={refresh}
          footer={canEdit && <ArchiveButton ticket={t} onChanged={refresh} />} />
      )}
      mainHidden={mainHidden && !!tool} onMainHidden={setMainHidden}
      rail={t && <PlanRail ticket={t} active={tool} onSelect={pickTool} skip={t.ticket_type === 'account' ? ['strategy', 'tickets'] : []} />}
      drawerWide={tool === 'process'}
      drawer={t && tool && <PlanDrawer key={`${tool}-${openActivity}-${openStep}-${staffing}`} tool={tool} ticket={t} activityId={openActivity} stepId={openStep} staffing={staffing}
        onClose={closeTool} onChanged={refresh} onDirty={setToolDirty} />}
      subtitle={t && (
        <>
        {/* Line two: what the ticket is, as plain grey text (the amount in green). Line three: its tags. */}
        <span className="block text-slate-500">
          {ticketKind(t)} #{t.id}
          {t.organization && <> · {t.organization}</>}
          {t.pipeline_status && <> · {t.pipeline_status}</>}
          {t.value != null && <> · <span className="text-emerald-700">{usd(t.value).replace('.00', '')}</span></>}
          {t.pwin && <> · <span className="text-brand-700" title={`PWIN: weighted PWIN Assessment, ${t.pwin.rated} of ${t.pwin.total} areas rated${t.pwin.penalties.length ? `. Held back by ${t.pwin.penalties.map((x) => x.title).join(', ')}` : ''}`}>PWIN {t.pwin.score}%</span></>}
        </span>
        <span className="mt-1 flex flex-wrap items-center gap-1.5">
          {!isBid && t.team_name && <span className="rounded bg-slate-100 px-1.5 text-slate-600">{t.team_name}</span>}
          {t.deal_status === 'won' && <span className="flex items-center gap-1 rounded bg-emerald-100 px-1.5 font-semibold text-emerald-800" title={t.won_at ? `Paid ${stamp(t.won_at)}` : 'Paid'}><Trophy size={11} /> Paid</span>}
          {t.deal_status === 'lost' && <span className="flex items-center gap-1 rounded bg-red-100 px-1.5 font-semibold text-red-800" title={t.lost_at ? `Lost ${stamp(t.lost_at)}` : 'Lost'}><XCircle size={11} /> Lost</span>}
          {isBid && t.deal_status === 'open' && !t.projected_win_date && !t.win_date_undetermined && (
            canEdit ? <button type="button" onClick={editDetails} className="rounded bg-amber-50 px-1.5 text-amber-800 ring-1 ring-amber-200 hover:bg-amber-100" title="Set the projected close date in Details">No close date</button>
              : <span className="rounded bg-amber-50 px-1.5 text-amber-800 ring-1 ring-amber-200">No close date</span>
          )}
          {t.event_id && (
            <Link to={`/events?open=${t.event_id}`} className="flex items-center gap-1 rounded bg-sky-50 px-1.5 text-sky-800 hover:underline" title="The event this ticket supports">
              <CalendarDays size={11} /> {t.event_name}
            </Link>
          )}
          {(t.events || []).map((e) => (
            <Link key={e.id} to={`/events?open=${e.id}`} className="flex items-center gap-1 rounded bg-sky-50 px-1.5 text-sky-800 hover:underline"
              title={e.sourced ? 'This lead came out of this event' : 'An event this opportunity is tied to'}>
              <CalendarDays size={11} /> {e.name}
            </Link>
          ))}
          {t.lost_reason && <span className="rounded bg-red-50 px-1.5 text-red-700" title="Lost reason">{t.lost_reason}</span>}
          {t.probability != null && <span className="rounded bg-slate-100 px-1.5 text-slate-600" title="Manual PWIN: set by hand in Deal details (the deal’s probability in Pipedrive)">Manual PWIN {t.probability}%</span>}
          <TicketLabels ticket={t} onChanged={refresh} readOnly={!canEdit} />
        </span>
        </>
      )}>
      {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {data && (
        <div className="space-y-5">
          {/* Marketing, then Lost and Paid (the owner's), right-justified above the process box. */}
          {isBid && <OutcomeBar ticket={t} canEdit={canEdit} onChanged={refresh} marketing={marketingButton} />}
          {t.ticket_type === 'work' && <div className="flex justify-end">{marketingButton}</div>}
          {t.ticket_type === 'bid' && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
              <span className="flex items-center gap-1.5"><Workflow size={14} className="text-brand-600" /> Process steps &amp; Staffing Events</span>
              <span className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
                {canEdit && t.deal_status === 'open' && (
                  <button type="button" className="btn px-2.5 py-1 text-xs" onClick={staffTicket} title="Staff this ticket for an RFI response, white paper, gate review, SOO, SOW, ROM or proposal: it joins the SSAC list">
                    <UserPlus size={13} /> Staff Ticket
                  </button>
                )}
                {gate && (
                  <button type="button" disabled={gateBusy} onClick={() => openGate(gate.type, canEdit)} className={PROCESS_BUTTON}
                    title={`The next review gate for a ticket in ${t.report_stage || t.pipeline_status}: opens the ${gate.type}, starting one if there isn’t one yet (no due date needed)`}>
                    <Flag size={13} /> {tagName(gate.tag)}
                  </button>
                )}
                {openSteps.map((s) => {
                  const m = milestoneOf(s.step_type);
                  return (
                    <button key={s.id} type="button" onClick={() => openEvent(s.id)} className={PROCESS_BUTTON}
                      title={`Open staffing event: ${s.step_type}${s.step_date ? `, due ${shortDate(s.step_date)}` : ''}. Opens it in the Staffing events pane.`}>
                      <Flag size={13} /> {m.tag ? tagName(m.tag) : s.step_type}
                    </button>
                  );
                })}
                <button type="button" className="btn-primary px-2.5 py-1 text-xs" onClick={() => setProcessOpen(true)}>Process view</button>
              </span>
            </div>
          )}
          <ViewOnlyNote />
          {/* Archiving is the owner's; others see it, disabled. */}
          <fieldset disabled={!canEdit} className="min-w-0 space-y-5">
            {t.ticket_type !== 'account' && <ArchiveBar ticket={t} onChanged={refresh} />}
          </fieldset>
          <Composer ticket={t} onPosted={refresh} canUpload={canEdit} />
          <Feed data={data} onChanged={refresh} onOpenActivity={showActivity} notePick={notePick} />
        </div>
      )}
    </SidePanel>
    {processOpen && t && (
      <div className="fixed inset-0 z-[60] flex flex-col bg-slate-50" role="dialog" aria-label={`Process view of ${t.opportunity_title}`}>
        <header className="flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-6 py-2.5">
          <button type="button" className="btn px-2.5 py-1.5 text-xs" onClick={() => setProcessOpen(false)}><ArrowLeft size={13} /> Back to ticket</button>
          <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-700"><Workflow size={15} className="text-brand-600" /> Process steps &amp; shaping history</span>
          <span className="w-28 text-right text-[11px] text-slate-400">Esc to go back</span>
        </header>
        <div className="min-h-0 flex-1">
          <ProcessTimeline ticketId={t.id} reloadKey={processKey} onOpenTool={(next) => { setProcessOpen(false); if (next) showTool(next); }} />
        </div>
      </div>
    )}
    </TicketAccess.Provider>
  );
}

/** The filter chips and the events under them, newest first. */
function Feed({ data, onChanged, onOpenActivity, notePick }) {
  const [filter, setFilter] = useState('all');
  const test = FILTERS.find(([k]) => k === filter)[2];
  return (
    <>
      <div className="flex flex-wrap gap-1.5">
        {FILTERS.map(([k, l, f]) => {
          const n = data.events.filter(f).length;
          return (
            <button key={k} type="button" onClick={() => setFilter(k)} disabled={k !== 'all' && !n}
              className={`rounded-full px-2.5 py-1 text-xs transition disabled:opacity-40 ${filter === k ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>
              {l} <span className="opacity-70">{n}</span>
            </button>
          );
        })}
      </div>
      <ol className="relative space-y-4 before:absolute before:top-2 before:bottom-2 before:left-[15px] before:w-px before:bg-slate-200">
        {data.events.filter(test).map((e) => <Event key={eventKey(e)} event={e} ticket={data.ticket} onChanged={onChanged} onOpenActivity={onOpenActivity} notePick={notePick} />)}
      </ol>
    </>
  );
}

/**
 * A ticket's timeline on its own, without the pane around it: the composer for notes and documents, then everything that has
 * happened, newest first. The priority account pane shows its hidden ticket this way. `reloadKey` changing reloads it.
 */
export function AccountTimeline({ ticketId, reloadKey = 0, onOpenActivity }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const load = () => api.get(`/tickets/${ticketId}/timeline`).then(setData).catch((e) => setError(e.message));
  useEffect(() => { load(); }, [ticketId, reloadKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="space-y-4">
      {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {!data && !error && <p className="text-sm text-slate-400">Loading…</p>}
      {data && (
        <>
          <Composer ticket={data.ticket} onPosted={load} />
          <Feed data={data} onChanged={load} onOpenActivity={onOpenActivity} />
        </>
      )}
    </div>
  );
}

/** Whoever owns the master ticket gets a note icon; everyone else their initials. */
function PostMarker({ author, ticket }) {
  if (author?.id && author.id === ticket.owner_id) {
    return (
      <span className="relative z-10 h-8 w-8 shrink-0 self-start rounded-full ring-4 ring-white" title={`Note from ${fullName(author)}, the ticket owner`}>
        <span className="grid h-8 w-8 place-items-center rounded-full bg-amber-100 text-amber-700"><StickyNote size={15} /></span>
        <Avatar user={author} size="xs" className="absolute -right-1.5 -bottom-1.5 ring-2 ring-white" />
      </span>
    );
  }
  return <span className="relative z-10 h-8 shrink-0 self-start rounded-full ring-4 ring-white"><Avatar user={author} size="md" /></span>;
}

/** The icon on the timeline rail that says where an event came from. */
function Marker({ event, ticket }) {
  const box = 'relative z-10 grid h-8 w-8 shrink-0 self-start place-items-center rounded-full ring-4 ring-white';
  if (event.type === 'comment') return <PostMarker author={event.author} ticket={ticket} />;
  if (event.type === 'activity') return <span className={`${box} bg-violet-100 text-violet-700`} title="Activity"><CalendarCheck size={15} /></span>;
  if (event.type === 'email') return <span className={`${box} bg-sky-100 text-sky-700`} title="Email"><Mail size={15} /></span>;
  if (event.type === 'file') return <span className={`${box} bg-emerald-100 text-emerald-700`} title="Document"><FileText size={15} /></span>;
  return <span className={`${box} bg-slate-200 text-slate-600`} title={ticketKind(ticket)}><Ticket size={15} /></span>;
}

function Meta({ event, children }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-1.5 pr-16 text-xs text-slate-500">
      <span><span className="font-semibold text-slate-800">{event.type === 'email' ? event.email.from || 'Someone' : fullName(event.author) || 'Someone'}</span> {children}</span>
      <span className="text-[11px] text-slate-400" title={fullStamp(event.at)}>{stamp(event.at)}</span>
    </div>
  );
}

/** Small hover toolbar: comment under the item, and edit for its author. */
function HoverActions({ onComment, onEdit, className = '' }) {
  return (
    <div className={`flex gap-0.5 rounded-md bg-white opacity-0 shadow-sm ring-1 ring-slate-200 transition group-hover/item:opacity-100 focus-within:opacity-100 ${className}`}>
      {onComment && (
        <button type="button" onClick={onComment} title="Comment" aria-label="Comment" className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-brand-700">
          <MessageSquarePlus size={14} />
        </button>
      )}
      {onEdit && (
        <button type="button" onClick={onEdit} title="Edit" aria-label="Edit" className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-brand-700">
          <Pencil size={14} />
        </button>
      )}
    </div>
  );
}

/** Inline editor for a comment or note body. */
function EditBox({ initial, onSave, onCancel }) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dirty = text.trim() !== initial;
  const ref = useRef(null);
  // Start editing with the cursor at the end of the text.
  useLayoutEffect(() => { const el = ref.current; el?.focus(); el?.setSelectionRange(el.value.length, el.value.length); }, []);
  const save = async () => {
    if (!text.trim() || busy) return;
    if (!dirty) return onCancel();
    setBusy(true);
    try { await onSave(text.trim()); } catch (e) { setError(e.message); setBusy(false); }
  };
  return (
    <div className="mt-1.5 rounded-lg border border-brand-500 bg-white ring-2 ring-brand-100">
      <MentionTextarea inputRef={ref} rows={3} value={text} onChange={(e) => setText(e.target.value)} disabled={busy}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(); }
          if (e.key === 'Escape') { e.stopPropagation(); if (!dirty || confirm('Discard your changes?')) onCancel(); }
        }}
        className="block w-full resize-none rounded-t-lg border-0 bg-transparent px-3 py-2 text-sm focus:ring-0 focus:outline-none" />
      <div className="flex items-center justify-between gap-2 border-t border-slate-100 px-3 py-1.5">
        <span className={`text-[11px] ${error ? 'text-red-600' : 'text-slate-400'}`}>{error || (dirty ? `Unsaved changes · ${SAVE_KEY} to save` : 'No changes yet · Esc to cancel')}</span>
        <span className="flex shrink-0 gap-1.5">
          <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="button" className="btn-primary px-2.5 py-1 text-xs" onClick={save} disabled={!dirty || !text.trim() || busy}>{busy ? 'Saving…' : 'Save'}</button>
        </span>
      </div>
    </div>
  );
}

function Event({ event: e, ticket, onChanged, onOpenActivity, notePick }) {
  const { user } = useAuth();
  const [replying, setReplying] = useState(false);
  const [editing, setEditing] = useState(false);

  const post = e.type === 'comment' ? e.comment : null;
  const about = post?.about; // a comment on an activity or one of its subtasks
  const mine = post && e.author?.id === user.id;
  const save = async (body) => {
    await api.put(`/tickets/comments/${e.comment.id}`, { body });
    setEditing(false);
    onChanged();
  };
  // Comments under a standalone comment are replies to it; under an activity they're comments on it; under anything
  // else they're attached to the item.
  const replyTo = e.type === 'comment' ? { parentId: e.comment.id }
    : { target: { type: e.type, id: e.activity?.id ?? e.file?.id ?? e.email?.id ?? ticket.id } };
  const isOwner = e.author?.id === ticket.owner_id;
  // A Pipedrive note from anyone but the ticket owner reads as a plain comment here; it keeps its pin only while pinned, so it can be unpinned.
  const isNote = e.type === 'comment' && e.comment.kind === 'note' && isOwner;
  const canPin = e.type === 'comment' && e.comment.kind === 'note' && (isOwner || e.comment.pinned) && canEditTicket(user, ticket);
  // On the Close to closing list: this comment or note can be the one the ticket's row shows.
  const pickable = !!notePick && e.type === 'comment' && !e.comment.parent_id && ['comment', 'note'].includes(e.comment.kind);
  const shownInList = pickable && notePick.shownIds.includes(e.comment.id);
  // Clicking the note itself picks it (not while selecting its text, or on a link in it).
  const pickForList = (ev) => {
    if (ev.target.closest?.('a')) return;
    const id = e.comment.id;
    // Shift-click adds this note to the ones showing, or takes it out; a plain click shows this note alone.
    if (ev.shiftKey) {
      window.getSelection?.()?.removeAllRanges();
      return notePick.onPick(shownInList ? notePick.shownIds.filter((x) => x !== id) : [...notePick.shownIds, id]);
    }
    if (String(window.getSelection?.() || '')) return;
    if (!(notePick.pickedIds.length === 1 && notePick.pickedIds[0] === id)) notePick.onPick([id]);
  };
  const pin = async () => { await api.put(`/tickets/comments/${e.comment.id}/pin`, { pinned: !e.comment.pinned }); onChanged(); };

  return (
    <li className="flex gap-3">
      <Marker event={e} ticket={ticket} />
      <div className="min-w-0 flex-1 pt-1">
        <div id={post ? `tl-${e.type === 'comment' ? 'c' : 'n'}-${post.id}` : undefined} className="group/item relative rounded-lg transition">
          <HoverActions className="absolute -top-1 right-0 z-10" onComment={() => setReplying(true)} onEdit={mine && !editing ? () => setEditing(true) : null} />

          {e.type === 'ticket' && <Meta event={e}>created this {ticketKind(ticket).toLowerCase()}</Meta>}

          {e.type === 'activity' && (
            <>
              <Meta event={e}>added an activity{e.activity.priorities && <> · a weekly priority ({e.activity.priorities})</>}</Meta>
              <button type="button" onClick={() => onOpenActivity(e.activity.id)} title="Open this activity"
                className="mt-1.5 block w-full rounded-lg border border-l-4 border-slate-200 border-l-violet-500 bg-white p-3 text-left text-sm transition hover:border-violet-400 hover:shadow-md">
                <div className="flex items-start justify-between gap-2">
                  <div className={`font-medium ${e.activity.done ? 'text-slate-400 line-through' : 'text-slate-800'}`}>{e.activity.subject}</div>
                  <ChevronRight size={15} className="mt-0.5 shrink-0 text-slate-300" />
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500">
                  {[e.activity.activity_type, e.activity.due_date && `due ${shortDate(e.activity.due_date)}${e.activity.due_time ? ` ${e.activity.due_time}` : ''}`,
                    e.activity.assignee, e.activity.done && 'done'].filter(Boolean).join(' · ')}
                </div>
              </button>
            </>
          )}

          {post && (
            <>
              <Meta event={e}>
                {about
                  ? <>commented on {about.subtask ? <>subtask <span className="font-medium text-slate-700">“{about.subtask}”</span> of </> : 'activity '}
                    <button type="button" onClick={() => about.activity_id && onOpenActivity(about.activity_id)} className="font-medium text-violet-700 hover:underline">{about.subject || 'an activity'}</button></>
                  : isOwner || isNote ? 'added a note' : 'commented'}
                {!about && e.comment.card_title && <> on <span className="font-medium text-slate-700">{e.comment.card_title}</span></>}
                {!about && e.comment.step && <> on <span className="font-medium text-slate-700">{e.comment.step.type}</span></>}
                {about && <span className="ml-1 rounded bg-violet-100 px-1.5 text-[10px] font-semibold tracking-wide text-violet-800 uppercase">Activity comment</span>}
                {canPin && (
                  <button type="button" onClick={pin} title={e.comment.pinned ? 'Unpin this note' : 'Pin this note to the top'}
                    className={`ml-1 inline-flex items-center gap-0.5 rounded px-1 text-[11px] ${e.comment.pinned ? 'bg-amber-100 font-medium text-amber-800' : 'text-slate-400 hover:text-slate-700'}`}>
                    <Pin size={11} /> {e.comment.pinned ? 'Pinned' : 'Pin'}
                  </button>
                )}
                {pickable && (
                  <button type="button" aria-pressed={shownInList}
                    onClick={() => notePick.onPick(notePick.pickedIds.includes(e.comment.id) ? notePick.pickedIds.filter((x) => x !== e.comment.id) : shownInList ? [e.comment.id] : [...notePick.pickedIds, e.comment.id])}
                    title={notePick.pickedIds.includes(e.comment.id) ? 'Picked as a status note in Close to closing. Click to take it out.' : shownInList ? 'Showing in Close to closing as the latest note. Click to keep it there.' : 'Add this note to the status note in Close to closing'}
                    className={`ml-1 inline-flex items-center rounded px-1 text-[11px] ${shownInList ? 'bg-brand-100 font-medium text-brand-800' : 'text-slate-400 hover:text-slate-700'}`}>
                    {shownInList ? 'Shown in C2C' : 'Show in C2C'}
                  </button>
                )}
              </Meta>
              {editing
                ? <EditBox initial={post.body} onSave={save} onCancel={() => setEditing(false)} />
                : (
                  <p onClick={pickable ? pickForList : undefined} onKeyDown={pickable ? (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pickForList(ev); } } : undefined}
                    role={pickable ? 'button' : undefined} tabIndex={pickable ? 0 : undefined} aria-pressed={pickable ? shownInList : undefined}
                    onMouseDown={pickable ? (ev) => { if (ev.shiftKey) ev.preventDefault(); } : undefined}
                    title={pickable ? (shownInList ? 'Showing as the status note in Close to closing. Shift-click to take it out.' : 'Click to make this the status note in Close to closing. Shift-click to add it to the ones showing.') : undefined}
                    className={`mt-1.5 rounded-lg px-3 py-2 text-sm break-words whitespace-pre-wrap text-slate-800 ${pickable ? 'cursor-pointer ' : ''}${shownInList ? 'outline-2 outline-offset-2 outline-brand-500 ' : pickable ? 'hover:outline-2 hover:outline-offset-2 hover:outline-brand-200 ' : ''}${about ? 'border-l-4 border-violet-500 bg-violet-50 ring-1 ring-violet-200' : isOwner || isNote ? 'bg-amber-50 ring-1 ring-amber-300' : 'bg-white ring-1 ring-slate-200'}`}>
                    <MentionText text={post.body} />
                  </p>
                )}
              {post.updated_at && !editing && <p className="mt-0.5 text-[11px] text-slate-400" title={fullStamp(post.updated_at)}>Edited {stamp(post.updated_at)}</p>}
            </>
          )}

          {e.type === 'file' && (
            <>
              <Meta event={e}>
                {e.file.url ? 'linked a document' : 'uploaded a document'}
                {e.file.step_type && <> to <span className="font-medium text-slate-700">{e.file.step_type}</span></>}
                {e.file.email_id && ' from an email'}
              </Meta>
              <div className="mt-1.5 flex items-center gap-1">
              <a href={`/api/tickets/files/${e.file.id}`} target={e.file.url ? '_blank' : undefined} rel={e.file.url ? 'noreferrer' : undefined}
                className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm hover:border-brand-500">
                <FileText size={16} className="shrink-0 text-emerald-600" />
                <span className="min-w-0 flex-1 truncate font-medium text-slate-800">{e.file.name}</span>
                {e.file.size != null && <span className="shrink-0 text-[11px] text-slate-400">{bytes(e.file.size)}</span>}
                {e.file.url ? <ExternalLink size={14} className="shrink-0 text-slate-400" /> : <Download size={14} className="shrink-0 text-slate-400" />}
              </a>
              {canEditTicket(user, ticket) && (
                <button type="button" className="btn-ghost shrink-0 px-2 py-1 text-slate-400 hover:text-red-600" aria-label={`Delete ${e.file.name}`} title="Delete file"
                  onClick={async () => { if (confirm(`Delete “${e.file.name}”?${e.file.synced ? ' It’s deleted from the deal in Pipedrive too.' : ''}`)) { await api.del(`/tickets/files/${e.file.id}`); onChanged(); } }}>
                  <Trash2 size={14} />
                </button>
              )}
              </div>
            </>
          )}

          {e.type === 'email' && (
            <>
              <Meta event={e}>sent an email{e.email.to && <> to <span className="text-slate-600">{e.email.to}</span></>}</Meta>
              <details className="mt-1.5 rounded-lg border border-slate-200 bg-white text-sm open:shadow-sm">
                <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2">
                  <Mail size={15} className="shrink-0 text-sky-600" />
                  <span className="min-w-0 flex-1 truncate font-medium text-slate-800">{e.email.subject || '(no subject)'}</span>
                  <ChevronRight size={14} className="shrink-0 text-slate-400" />
                </summary>
                <div className="border-t border-slate-100 px-3 py-2">
                  {e.email.cc && <p className="mb-1 text-[11px] text-slate-500">Cc: {e.email.cc}</p>}
                  <p className="text-sm break-words whitespace-pre-wrap text-slate-700"><LinkText text={e.email.body || 'No message body.'} /></p>
                </div>
              </details>
            </>
          )}
        </div>

        {e.replies?.length > 0 && (
          <ul className="mt-2 space-y-1 border-l-2 border-slate-100 pl-3">
            {e.replies.map((r) => <Reply key={r.id} reply={r} onComment={() => setReplying(true)} onChanged={onChanged} />)}
          </ul>
        )}

        {replying && (
          <ReplyBox compact autoFocus className="mt-2" ticketId={ticket.id} {...replyTo}
            placeholder="Write a comment… (@ to mention someone)"
            onCancel={() => setReplying(false)} onPosted={() => { setReplying(false); onChanged(); }} />
        )}
      </div>
    </li>
  );
}

function Reply({ reply: r, onComment, onChanged }) {
  const { user } = useAuth();
  const [editing, setEditing] = useState(false);
  const save = async (body) => {
    await api.put(`/tickets/comments/${r.id}`, { body });
    setEditing(false);
    onChanged();
  };
  return (
    <li id={`tl-c-${r.id}`} className="group/item relative flex gap-2 rounded-md py-1 pr-1 transition">
      <Avatar user={r.author} size="xs" className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <div className="pr-16 text-xs">
          <span className="font-semibold text-slate-800">{fullName(r.author)}</span>{' '}
          <span className="text-[11px] text-slate-400" title={fullStamp(r.created_at)}>{stamp(r.created_at)}</span>
          {r.updated_at && <span className="text-[11px] text-slate-400" title={fullStamp(r.updated_at)}> · edited</span>}
        </div>
        {editing
          ? <EditBox initial={r.body} onSave={save} onCancel={() => setEditing(false)} />
          : <p className="text-sm break-words whitespace-pre-wrap text-slate-700"><MentionText text={r.body} /></p>}
      </div>
      {!editing && <HoverActions className="absolute top-0 right-0" onComment={onComment} onEdit={r.author?.id === user.id ? () => setEditing(true) : null} />}
    </li>
  );
}

/**
 * The box at the top of the timeline, in two tabs: "New comment or note" (plus document upload), and "Activities", where an
 * activity and its subtasks are added right there.
 */
function Composer({ ticket, onPosted, canUpload = true }) {
  const ticketId = ticket.id;
  const [tab, setTab] = useState('post'); // post | activity
  const [mode, setMode] = useState('post'); // post | file
  const [text, setText] = useState('');
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef(null);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (mode === 'file') {
        const fd = new FormData();
        fd.append('file', file);
        await api.post(`/tickets/${ticketId}/files`, fd);
        setFile(null);
        if (fileRef.current) fileRef.current.value = '';
      } else {
        await api.post(`/tickets/${ticketId}/comments`, { body: text, kind: 'comment' });
        setText('');
      }
      onPosted();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const ready = mode === 'file' ? !!file : !!text.trim();

  return (
    <section className="space-y-2 rounded-lg bg-slate-50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="tablist" aria-label="Add to this ticket" className="flex items-center gap-4">
          {[['post', mode === 'file' ? 'Upload document' : canUpload ? 'New comment or note' : 'New comment'], ['activity', 'Activities']].map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
              className={`-mb-px border-b-2 pb-1 text-xs font-semibold tracking-wide uppercase transition ${tab === key ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-400 hover:text-slate-700'}`}>{label}</button>
          ))}
        </div>
        {canUpload && tab === 'post' && (
          <button type="button" onClick={() => setMode(mode === 'file' ? 'post' : 'file')} className="flex items-center gap-1 text-xs text-slate-600 hover:text-brand-700">
            {mode === 'file' ? '← Write a comment or note instead' : <><Upload size={13} /> Upload document</>}
          </button>
        )}
      </div>

      {tab === 'activity' ? <QuickActivity ticket={ticket} onSaved={onPosted} /> : (
      <>
      {mode === 'file' ? (
        <label className={`flex cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed px-3 py-5 text-sm transition ${file ? 'border-emerald-300 bg-emerald-50/50 text-emerald-800' : 'border-slate-300 bg-white text-slate-500 hover:border-brand-500'}`}>
          <Upload size={18} />
          {file ? <span className="font-medium">{file.name} <span className="font-normal text-slate-500">· {bytes(file.size)}</span></span> : <span>Choose a file (up to 25 MB)</span>}
          <input ref={fileRef} type="file" className="sr-only" onChange={(e) => setFile(e.target.files[0] || null)} />
        </label>
      ) : (
        <MentionTextarea className="input min-h-20 text-sm" value={text} onChange={(e) => setText(e.target.value)}
          placeholder="Write a comment or note… (@ to mention someone)"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (ready) submit(); }
            if (e.key === 'Escape' && text) { e.stopPropagation(); setText(''); }
          }} />
      )}

      <div className="flex items-center justify-between gap-2">
        <span className={`text-[11px] ${error ? 'text-red-600' : 'text-slate-400'}`}>{error || (mode === 'file' ? '' : `${SAVE_KEY} to post · @ to mention`)}</span>
        <button type="button" className="btn-primary px-3 py-1.5 text-xs" onClick={submit} disabled={!ready || busy}>
          {busy ? <><Loader2 size={12} className="animate-spin" /> {mode === 'file' ? 'Uploading…' : 'Posting…'}</> : mode === 'file' ? 'Upload' : 'Post'}
        </button>
      </div>
      </>
      )}
    </section>
  );
}

/** Archive the ticket (it leaves the boards; restore it here or from the Archive page), or restore an archived one. */
/**
 * Won, lost or open: the deal's status, apart from its stage (as in Pipedrive). Won puts the ticket into Delivery as a
 * contract (its button reads Paid); lost asks for a reason. On a Pipedrive deal the change is synced to Pipedrive.
 * The row is right-justified and starts with `marketing` (the Marketing button, which anyone can use); Lost, Paid and
 * Reopen are the owner's, so someone else sees a closed deal's outcome with Reopen disabled, and no Lost or Paid.
 */
function OutcomeBar({ ticket: t, canEdit, onChanged, marketing }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [losing, setLosing] = useState(false);
  const [reason, setReason] = useState(t.lost_reason || '');
  const [program, setProgram] = useState(null);
  const set = async (deal_status, lost_reason) => {
    setBusy(true);
    setError('');
    try {
      const r = await api.put(`/tickets/${t.id}/outcome`, { deal_status, lost_reason });
      setProgram(r.program);
      setLosing(false);
      onChanged();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const synced = t.pipedrive_id ? ' Pipedrive follows.' : '';
  if (t.deal_status === 'won') {
    return (
      <div className="space-y-2">
      <div className="flex justify-end">{marketing}</div>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
        <span className="flex items-center gap-1.5"><Trophy size={14} /> Paid{t.won_at ? ` ${stamp(t.won_at)}` : ''}. It’s a contract in Delivery.</span>
        <span className="flex items-center gap-2">
          <Link to={`/delivery?open=${program?.id ?? ''}&ticket=${t.id}`} className="flex items-center gap-1 text-xs font-medium text-emerald-800 hover:underline"><BriefcaseBusiness size={13} /> Open in Delivery</Link>
          <button type="button" className="btn px-2.5 py-1 text-xs" disabled={busy || !canEdit} onClick={() => confirm(`Reopen “${t.opportunity_title}”? Its contract in Delivery goes on hold.${synced}`) && set('open')}><Undo2 size={13} /> Reopen</button>
        </span>
      </div>
      </div>
    );
  }
  if (t.deal_status === 'lost') {
    return (
      <div className="space-y-2">
      <div className="flex justify-end">{marketing}</div>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-900">
        <span className="flex items-center gap-1.5"><XCircle size={14} /> Lost{t.lost_at ? ` ${stamp(t.lost_at)}` : ''}{t.lost_reason ? ` · ${t.lost_reason}` : ''}</span>
        <button type="button" className="btn px-2.5 py-1 text-xs" disabled={busy || !canEdit} onClick={() => confirm(`Reopen “${t.opportunity_title}”?${synced}`) && set('open')}><Undo2 size={13} /> Reopen</button>
      </div>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {marketing}
        {canEdit && !losing && (
          <>
            <button type="button" className="btn px-2.5 py-1 text-xs text-red-700" disabled={busy} onClick={() => setLosing(true)}><XCircle size={13} /> Lost</button>
            <button type="button" className="btn-primary px-2.5 py-1 text-xs" disabled={busy} title={`Mark this deal paid. It moves into Delivery as a contract.${synced}`}
              onClick={() => confirm(`Mark “${t.opportunity_title}” paid? It moves into Delivery as a contract.${synced}`) && set('won')}><Trophy size={13} /> Paid</button>
          </>
        )}
      </div>
      {losing && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-red-50 p-3 text-sm">
          <span className="font-medium text-red-900">Why was it lost?</span>
          <input className="input h-8 min-w-48 flex-1 py-0 text-sm" list="lost-reasons" placeholder="Reason" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
          <datalist id="lost-reasons">{(t.lost_reasons || []).map((x) => <option key={x} value={x} />)}</datalist>
          <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => setLosing(false)} disabled={busy}>Cancel</button>
          <button type="button" className="btn px-2.5 py-1 text-xs text-red-700" disabled={busy} onClick={() => set('lost', reason)}>{busy ? <Loader2 size={13} className="animate-spin" /> : <XCircle size={13} />} Mark lost</button>
        </div>
      )}
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}

/**
 * The ticket's name at the top of its pane. Its owner or an admin renames it in place: Enter saves, Escape leaves it. On a
 * pipeline ticket the pencil is `onEdit` instead: it opens the Details box with every field, the name among them, editable.
 */
function TicketName({ ticket, canEdit, onChanged, onEdit = null }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(ticket.opportunity_title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const start = () => { setName(ticket.opportunity_title); setError(''); setEditing(true); };
  const save = async () => {
    const title = name.trim();
    if (busy) return;
    if (!title || title === ticket.opportunity_title) return setEditing(false);
    setBusy(true);
    try { await api.put(`/tickets/${ticket.id}/title`, { title }); setEditing(false); onChanged(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  if (!editing) {
    return (
      <span className="group inline-flex max-w-full items-start gap-1.5">
        <span className="min-w-0 break-words">{ticket.opportunity_title}</span>
        {canEdit && (
          <button type="button" onClick={onEdit || start} title={onEdit ? 'Edit this ticket’s details' : 'Rename this ticket'} aria-label={onEdit ? 'Edit this ticket’s details' : 'Rename this ticket'}
            className="mt-0.5 shrink-0 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-brand-700"><Pencil size={13} /></button>
        )}
      </span>
    );
  }
  return (
    <span className="block">
      <input className="input h-9 w-full text-sm font-semibold" value={name} autoFocus maxLength={255} disabled={busy} aria-label="Ticket name"
        onChange={(e) => setName(e.target.value)} onBlur={save}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } if (e.key === 'Escape') { e.stopPropagation(); setEditing(false); } }} />
      {error && <span className="mt-1 block text-xs font-normal text-red-600">{error}</span>}
    </span>
  );
}

/** Archiving a pipeline ticket takes typing ARCHIVE first, so it can't be done with a stray click. */
function ConfirmArchive({ ticket, onCancel, onConfirm }) {
  const [typed, setTyped] = useState('');
  const ok = typed.trim() === 'ARCHIVE';
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onCancel]);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/30 p-4" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <form role="dialog" aria-label="Archive this ticket" className="w-full max-w-sm space-y-3 rounded-xl bg-white p-4 text-left shadow-xl"
        onSubmit={(e) => { e.preventDefault(); if (ok) onConfirm(); }}>
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900"><Archive size={15} /> Archive this ticket?</h3>
        <p className="text-sm break-words text-slate-600">
          <span className="font-medium text-slate-800">{ticket.opportunity_title}</span> comes off the boards and goes to Closed deals under Other. It can be restored from there.
        </p>
        <div>
          <label className="label" htmlFor="archive-confirm">Type ARCHIVE to confirm</label>
          <input id="archive-confirm" className="input h-9 text-sm" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus autoComplete="off" placeholder="ARCHIVE" />
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn h-8 px-3 py-0 text-sm" onClick={onCancel}>Cancel</button>
          <button type="submit" className="btn-primary h-8 px-3 py-0 text-sm" disabled={!ok}>Archive ticket</button>
        </div>
      </form>
    </div>
  );
}

function ArchiveBar({ ticket, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const isBid = ticket.ticket_type === 'bid';
  const set = async (archived) => {
    setBusy(true);
    setError('');
    try { await api.put(`/tickets/${ticket.id}/lane`, { archived }); onChanged(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  if (ticket.archived) {
    const how = ticket.pipedrive_deleted_at ? 'was deleted in Pipedrive, so it is archived here' : ticket.pipedrive_archived_at ? 'is archived in Pipedrive, so it is archived here too' : 'is archived';
    return (
      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-700">
          <span className="flex items-center gap-1.5"><Archive size={14} /> This ticket {how} and off the boards.</span>
          <span className="flex items-center gap-2">
            {isBid
              ? <Link to="/closed-deals" className="text-xs text-brand-700 hover:underline">Open Closed deals</Link>
              : <Link to="/tickets/done" className="text-xs text-brand-700 hover:underline">Open the Done archive</Link>}
            {ticket.pipedrive_archived_at
              ? <span className="text-xs text-slate-500">Unarchive it in Pipedrive and it comes back on the next pull.</span>
              : <button type="button" className="btn px-2.5 py-1 text-xs" onClick={() => set(false)} disabled={busy}><RotateCcw size={13} /> Restore</button>}
          </span>
        </div>
        {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      </div>
    );
  }
  // A pipeline ticket is archived from the foot of its Details box (see ArchiveButton).
  if (isBid) return null;
  return (
    <div className="space-y-1">
      <div className="flex justify-end">
        <button type="button" className="btn-ghost px-2 py-1 text-xs text-slate-500" onClick={() => set(true)} disabled={busy}
          title="Move this ticket to the Done archive. Restore it from there any time.">
          <Archive size={13} /> Move to the Done archive
        </button>
      </div>
      {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
    </div>
  );
}

/**
 * Archive ticket, at the foot of a pipeline ticket's Details box. It takes typing ARCHIVE first. Nothing shows on a ticket
 * that's already archived, or on a won deal: that one is reopened first (its contract goes on hold), then archived.
 */
function ArchiveButton({ ticket, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  if (ticket.archived || ticket.deal_status === 'won') return null;
  const archive = async () => {
    setConfirming(false);
    setBusy(true);
    setError('');
    try { await api.put(`/tickets/${ticket.id}/lane`, { archived: true }); onChanged(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  return (
    <>
      {error && <span className="text-xs text-red-600">{error}</span>}
      <button type="button" className="btn-ghost px-2 py-1 text-xs text-slate-500" onClick={() => setConfirming(true)} disabled={busy}
        title="Take this deal off the boards. It goes to Closed deals under Other, and can be restored from here.">
        <Archive size={13} /> Archive ticket
      </button>
      {confirming && <ConfirmArchive ticket={ticket} onCancel={() => setConfirming(false)} onConfirm={archive} />}
    </>
  );
}
