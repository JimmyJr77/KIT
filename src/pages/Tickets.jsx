import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Search, Package, CheckSquare, CheckCircle2, MessageSquare, Paperclip, ListOrdered, UserRound, Plus, ArrowDownAZ, Columns3, MapPin } from 'lucide-react';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { ago, fullStamp, ticketKind } from '../lib/format.js';
import { useApi } from '../lib/data.js';
import { useStored, usePrune } from '../lib/stored.js';
import { usd } from '../lib/travelCalc.js';
import PageHeader from '../components/PageHeader.jsx';
import TicketTimeline from './TicketTimeline.jsx';
import NewTicketPanel from './NewTicketPanel.jsx';
import TicketLanes from './TicketLanes.jsx';
import NextStepBadge from '../components/NextStepBadge.jsx';
import NextStepQuick from '../components/NextStepQuick.jsx';
import { LabelList } from '../components/Labels.jsx';

/** Work Tickets: every work ticket the user created or has priorities on. Pipeline tickets aren't listed here; they're on the BD Pipeline. */
export default function Tickets() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const teams = useApi('/teams');
  // What's set on this page is kept for this person: it's still set after a reload or a visit to another page.
  const text = { valid: (v) => typeof v === 'string' };
  const [scope, setScope] = useStored('tickets.scope', 'mine', { valid: (v) => ['mine', 'all'].includes(v) }); // mine | all
  const [teamId, setTeamId] = useStored('tickets.team', '', text);
  const [q, setQ] = useStored('tickets.q', '', text);
  const [tickets, setTickets] = useState(null);
  const [creating, setCreating] = useState(false);
  // Alphabetical cards or swim lanes.
  const [view, setView] = useStored('tickets.view', 'az', { valid: (v) => ['az', 'lanes'].includes(v), legacy: 'kit.tickets.view' });
  // Narrow to one person's tickets. (Work tickets have no territory or BD director to filter or group by.)
  const [person, setPerson] = useStored('tickets.person', '', text); // someone on the chosen team (or anyone, with all teams)
  const users = useApi('/users');
  // A kept team that's since been deleted goes back to all of them (PersonSelect does the same for the person).
  usePrune(teamId, setTeamId, teams.data ? teams.data.teams.map((t) => t.id) : null);
  const openId = Number(params.get('open')) || null;

  const load = () => {
    const p = new URLSearchParams({ scope, q, kind: 'work' }); // work tickets only: pipeline tickets are on the BD Pipeline
    if (scope !== 'mine' && teamId) p.set('team', teamId);
    return api.get(`/tickets?${p}`).then((d) => setTickets(d.tickets));
  };
  useEffect(() => {
    const h = setTimeout(load, q ? 200 : 0);
    return () => clearTimeout(h);
  }, [scope, q, teamId]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = (id) => setParams(id ? { open: String(id) } : {});
  // The next-step circle opens a quick popup on that step; from there the ticket opens on the activity (or on the Activity
  // pane, when there's no next step).
  const [quick, setQuick] = useState(null);
  const openStep = setQuick;
  const openOnStep = (t) => setParams({ open: String(t.id), activity: String(t.next_step?.id ?? 0) });
  const activityParam = params.get('activity');
  // Archived tickets leave both views: they're in the Done archive.
  const live = (tickets || []).filter((t) => !person || t.created_by === Number(person)).filter((t) => !t.archived)
    .sort((a, b) => a.opportunity_title.localeCompare(b.opportunity_title, undefined, { sensitivity: 'base' }));

  return (
    <div className="space-y-5 p-8">
      <PageHeader title="Work Tickets" subtitle="Work tickets you own or work on. Select one for its timeline. Pipeline tickets are on the BD Pipeline.">
        {/* Team and the toggle share one height (h-9). Team narrows All tickets. */}
        <select className="input h-9 w-44 py-0" value={teamId} onChange={(e) => setTeamId(e.target.value)} disabled={scope === 'mine'}
          aria-label="Team" title={scope === 'mine' ? 'Team applies to All tickets' : 'Team'}>
          <option value="">All teams</option>
          {teams.data?.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <div className="flex h-9 rounded-md bg-white p-0.5 text-sm ring-1 ring-slate-300">
          {[['mine', 'My tickets'], ['all', 'All tickets']].map(([k, l]) => (
            <button key={k} type="button" onClick={() => setScope(k)}
              className={`rounded px-3 ${scope === k ? 'bg-brand-600 text-white' : 'text-slate-600 hover:text-slate-900'}`}>{l}</button>
          ))}
        </div>
        <button type="button" className="btn h-9 text-sm" onClick={() => navigate('/tickets/done')}
          title="Every finished work ticket, including those that left this page after 14 days in Done.">
          <CheckCircle2 size={15} /> Done archive
        </button>
      </PageHeader>

      <div className="flex flex-wrap items-end gap-3">
        <button type="button" onClick={() => setCreating(true)} title="New work ticket" aria-label="New work ticket"
            className="btn-primary h-[38px] w-[38px] shrink-0 p-0"><Plus size={18} /></button>
        <div className="relative w-full max-w-md">
          <Search size={15} className="absolute top-2.5 left-3 text-slate-400" />
          <input className="input pl-9" placeholder="Search by opportunity or organization…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="flex h-[38px] rounded-md bg-white p-0.5 text-sm ring-1 ring-slate-300" role="radiogroup" aria-label="View">
          {[['az', 'A–Z', ArrowDownAZ], ['lanes', 'Swim lanes', Columns3]].map(([k, l, Icon]) => (
            <button key={k} type="button" role="radio" aria-checked={view === k} onClick={() => setView(k)} title={l} aria-label={l}
              className={`grid w-[34px] place-items-center rounded ${view === k ? 'bg-brand-600 text-white' : 'text-slate-600 hover:text-slate-900'}`}>
              <Icon size={16} />
            </button>
          ))}
        </div>
        <PersonSelect users={users.data?.users} team={scope === 'mine' ? null : teams.data?.teams.find((t) => t.id === Number(teamId))}
          value={person} onChange={setPerson} className="h-[38px] w-48" />
      </div>

      {tickets && !live.length && (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white py-16 text-center text-slate-400">
          <Package size={28} className="mx-auto mb-2 text-slate-300" />
          {q ? 'No work tickets match your search.' : scope === 'mine'
            ? `No work tickets yet, ${user.first_name}. They appear here once you create one or are assigned to a priority on one.`
            : 'No work tickets yet.'}
        </div>
      )}

      {view === 'lanes' && tickets && live.length > 0 && <TicketLanes tickets={live} onOpen={open} onOpenStep={openStep} onChanged={load} />}

      {view === 'az' && (
      <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(19rem,1fr))]">
        {live.map((t) => (
          <div key={t.id} className="relative">
          <button type="button" onClick={() => open(t.id)}
            className={`flex h-full w-full flex-col rounded-xl border bg-white p-4 pr-12 text-left shadow-sm transition hover:border-brand-500 hover:shadow-md ${openId === t.id ? 'border-brand-500 ring-2 ring-brand-100' : 'border-slate-200'}`}>
            <div className="mb-1 flex items-start justify-between gap-2">
              <div className="flex min-w-0 items-start gap-2">
                <div className="min-w-0">
                  <div className="font-semibold leading-snug text-slate-900">{t.opportunity_title}</div>
                  <div className="truncate text-xs text-slate-500">{t.organization || `Ticket #${t.id}`}</div>
                  <LabelList labels={t.labels} unq={t.unq} qualified={t.qualified} marketing={t.marketing} className="mt-1" />
                  {t.ticket_type !== 'work' ? (
                    <div className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-slate-400" title="BD director">
                      <UserRound size={11} /> {t.director_first_name ? `${t.director_first_name} ${t.director_last_name}` : 'No BD director'}
                    </div>
                  ) : t.owner_first_name && (
                    <div className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-slate-400">
                      <UserRound size={11} /> {t.owner_first_name} {t.owner_last_name}{t.owner_team && ` · ${t.owner_team}`}
                    </div>
                  )}
                </div>
              </div>
              <span className="shrink-0 text-[11px] text-slate-400" title={fullStamp(t.last_activity)}>{ago(t.last_activity)}</span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
              <span className={`rounded px-1.5 py-0.5 font-semibold ${t.ticket_type === 'work' ? 'bg-slate-200 text-slate-700' : 'bg-brand-50 text-brand-700'}`}>{ticketKind(t)}</span>
              {t.pipeline_status && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600">{t.pipeline_status}</span>}
              {t.value != null && <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-700">{usd(t.value).replace('.00', '')}</span>}
              {t.territory_name && <span className="flex items-center gap-1 rounded bg-teal-50 px-1.5 py-0.5 text-teal-800"><MapPin size={11} /> {t.territory_name}</span>}
            </div>
            <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 border-t border-slate-100 pt-2 text-xs text-slate-500">
              <Stat icon={ListOrdered} n={t.card_count} label="priorit" plural={['y', 'ies']} />
              <span className="flex items-center gap-1" title="Tasks done / total"><CheckSquare size={12} /> {t.tasks.done}/{t.tasks.open + t.tasks.done}</span>
              {t.question_count > 0 && <Stat icon={MessageSquare} n={t.question_count} label="question" plural={['', 's']} accent />}
              {t.comment_count > 0 && <Stat icon={MessageSquare} n={t.comment_count} label="comment" plural={['', 's']} />}
              {t.file_count > 0 && <Stat icon={Paperclip} n={t.file_count} label="document" plural={['', 's']} />}
            </div>
          </button>
          <NextStepBadge step={t.next_step} onOpen={() => openStep(t)} className="absolute top-1/2 right-3 -translate-y-1/2" />
          </div>
        ))}
      </div>
      )}


      {creating && (
        <NewTicketPanel workOnly onClose={() => setCreating(false)}
          onCreated={(t) => { setCreating(false); load(); open(t.id); }} />
      )}

      {quick && <NextStepQuick ticket={quick} onClose={() => setQuick(null)} onChanged={load} onOpenTicket={() => { openOnStep(quick); setQuick(null); }} />}
      {openId && (
        <TicketTimeline key={`${openId}-${activityParam}`} ticketId={openId} focus={params.get('focus')} onClose={() => open(null)} onChanged={load}
          activityId={activityParam == null ? undefined : Number(activityParam) || null} />
      )}
    </div>
  );
}

function Stat({ icon: Icon, n, label, plural, accent }) {
  return (
    <span className={`flex items-center gap-1 ${accent ? 'text-amber-700' : ''}`}>
      <Icon size={12} /> {n} {label}{n === 1 ? plural[0] : plural[1]}
    </span>
  );
}

/**
 * Narrow the tickets to one person: everyone on the chosen team ("All BD", say), or everyone at all with no team
 * chosen. A ticket is theirs when they own it.
 */
function PersonSelect({ users, team, value, onChange, className = '' }) {
  const people = (users || []).filter((u) => u.active !== 0 && (!team || (u.teams || []).some((x) => x.id === team.id)))
    .sort((a, b) => `${a.last_name} ${a.first_name}`.localeCompare(`${b.last_name} ${b.first_name}`, undefined, { sensitivity: 'base' }));
  // Someone chosen who isn't on the newly chosen team is let go.
  useEffect(() => { if (value && users && !people.some((u) => u.id === Number(value))) onChange(''); }, [team?.id, users]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <select className={`input py-0 text-sm ${className}`} value={value} onChange={(e) => onChange(e.target.value)} aria-label={team ? `Person on ${team.name}` : 'Person'}>
      <option value="">{team ? `All ${team.name}` : 'All people'}</option>
      {people.map((u) => <option key={u.id} value={u.id}>{u.first_name} {u.last_name}</option>)}
    </select>
  );
}
