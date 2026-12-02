import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, CalendarDays, Lock, MapPin, User } from 'lucide-react';
import { api } from '../lib/api.js';
import { PURPOSE_FIELDS, LOCK_FIELDS, tripCosts, usd } from '../lib/travelCalc.js';
import { shortDate } from '../lib/format.js';
import { locationLabel } from '../components/LocationInput.jsx';
import { Approval, ApprovalBadge } from './TripForm.jsx';

const noCents = (n) => usd(Math.round(n || 0)).replace('.00', '');
const monthLabel = (ym, opts = { month: 'long', year: 'numeric' }) => new Date(`${ym}-15T12:00:00`).toLocaleDateString('en-US', opts);
const dated = (iso) => shortDate(iso, { month: 'short', day: 'numeric', year: 'numeric' });

/**
 * A travel request, laid out for whoever decides it: what it's for, what it's estimated to cost, and the travel spend
 * around it, for the requester and for their team. Approve or decline here; the trip itself is one link away.
 */
export default function TripDecision() {
  const { id } = useParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const load = () => api.get(`/travel/${id}/decision`).then(setData).catch((e) => setError(e.message));
  useEffect(() => { setData(null); setError(''); load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) {
    return (
      <div className="mx-auto max-w-3xl p-8">
        <BackLink />
        <p className="panel text-sm text-slate-600">This travel request can’t be opened: {error}. It may have been deleted.</p>
      </div>
    );
  }
  if (!data) return <div className="p-8 text-sm text-slate-400">Loading travel request…</div>;

  const { trip, totals, averages, sameMonth } = data;
  const first = trip.traveler_name.split(' ')[0];
  const teamLabel = data.team.names.length ? data.team.names.join(' + ') : 'All travelers';
  const subject = data.event_name || locationLabel(trip.location_to) || 'Trip';
  const calendarMonth = monthLabel(data.month, { month: 'long' });

  return (
    <div className="mx-auto max-w-7xl p-8">
      <BackLink />
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold text-slate-900">Travel request · {subject}</h1>
            <ApprovalBadge approval={trip.approval} />
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-600">
            <span className="inline-flex items-center gap-1.5"><User size={14} className="text-slate-400" /> {trip.traveler_name}</span>
            <span className="inline-flex items-center gap-1.5"><MapPin size={14} className="text-slate-400" /> {locationLabel(trip.location_from) || '—'} → {locationLabel(trip.location_to) || '—'}</span>
            <span className="inline-flex items-center gap-1.5"><CalendarDays size={14} className="text-slate-400" /> {dated(trip.date_from)} to {dated(trip.date_to)} · {trip.quarter}</span>
          </div>
        </div>
        <Link to={`/travel?open=${trip.id}`} className="btn h-9">Open trip details <ArrowRight size={15} /></Link>
      </div>

      <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <div className="min-w-0 space-y-6">
          <Purpose trip={trip} eventName={data.event_name} />

          <section className="panel space-y-4">
            <div>
              <h2 className="text-lg font-semibold">Travel spend around this trip</h2>
              <p className="mt-0.5 text-xs text-slate-500">
                {first} alone, and {data.team.names.length ? `everyone whose travel counts in ${teamLabel}` : 'everyone who travels'}. A trip counts in the month it starts, so the estimates include this one.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm tabular-nums">
                <thead className="text-left text-xs uppercase text-slate-500">
                  <tr>
                    <th className="py-2 pr-4 font-medium" />
                    <th className="px-3 py-2 text-right font-medium" colSpan={2}>Estimated</th>
                    <th className="px-3 py-2 text-right font-medium" colSpan={2}>Actual</th>
                  </tr>
                  <tr className="border-b border-slate-200 normal-case">
                    <th className="pb-2 pr-4 font-normal" />
                    {['e', 'a'].map((k) => [<th key={`${k}r`} className="px-3 pb-2 text-right font-normal">{first}</th>, <th key={`${k}t`} className="px-3 pb-2 text-right font-normal">{teamLabel}</th>])}
                  </tr>
                </thead>
                <tbody>
                  {[[monthLabel(data.month), totals.month], [data.quarter, totals.quarter]].map(([label, t]) => (
                    <tr key={label} className="border-b border-slate-100">
                      <th scope="row" className="py-3 pr-4 text-left font-medium text-slate-800">{label}</th>
                      {['requester', 'team'].map((who) => (
                        <td key={who} className="px-3 py-3 text-right">
                          <div className="font-semibold text-slate-900">{noCents(t[who].estimated)}</div>
                          <div className="text-[11px] text-slate-400">{t[who].trips} trip{t[who].trips === 1 ? '' : 's'}</div>
                        </td>
                      ))}
                      {['requester', 'team'].map((who) => (
                        <td key={who} className="px-3 py-3 text-right align-top font-semibold text-emerald-800">{noCents(t[who].actual)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Share trip={trip} totals={totals} month={monthLabel(data.month, { month: 'long' })} quarter={data.quarter} teamLabel={teamLabel} />
          </section>

          <section className="panel space-y-4">
            <div>
              <h2 className="text-lg font-semibold">What travel usually costs</h2>
              <p className="mt-0.5 text-xs text-slate-500">
                {averages.months
                  ? `Actual spend per month, averaged over ${averages.months === 1 ? monthLabel(averages.from) : `${monthLabel(averages.from, { month: 'short', year: 'numeric' })} to ${monthLabel(averages.to, { month: 'short', year: 'numeric' })}`} (${averages.months} full month${averages.months === 1 ? '' : 's'}).`
                  : 'No full month of actual costs has been entered yet, so there are no averages to show.'}
              </p>
            </div>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Stat label="Average monthly actual spend" who={teamLabel} value={averages.team} />
              <Stat label="Average monthly spend" who={first} value={averages.requester} />
              <Stat label={`Average ${calendarMonth} spend`} who={teamLabel} value={sameMonth.team} note={sameMonth.years.length ? `${sameMonth.years.length} earlier year${sameMonth.years.length === 1 ? '' : 's'}` : `No earlier ${calendarMonth} on record`} />
              <Stat label={`Average ${calendarMonth} spend`} who={first} value={sameMonth.requester} note={sameMonth.years.length ? `${sameMonth.years.length} earlier year${sameMonth.years.length === 1 ? '' : 's'}` : `No earlier ${calendarMonth} on record`} />
            </div>
            {sameMonth.years.length > 0 && (
              <table className="w-full max-w-md text-sm tabular-nums">
                <thead className="text-left text-xs uppercase text-slate-500">
                  <tr className="border-b border-slate-200">
                    <th className="py-2 font-medium">{calendarMonth}, actual</th>
                    <th className="px-3 py-2 text-right font-medium normal-case">{first}</th>
                    <th className="py-2 pl-3 text-right font-medium normal-case">{teamLabel}</th>
                  </tr>
                </thead>
                <tbody>
                  {sameMonth.years.map((y) => (
                    <tr key={y.year} className="border-b border-slate-100">
                      <th scope="row" className="py-2 text-left font-normal text-slate-700">{y.year}</th>
                      <td className="px-3 py-2 text-right">{noCents(y.requester)}</td>
                      <td className="py-2 pl-3 text-right">{noCents(y.team)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </div>

        <aside className="lg:sticky lg:top-8 lg:self-start">
          <Costs trip={trip} />
          <Approval trip={trip} review={false} onDecided={(t) => setData((d) => ({ ...d, trip: { ...d.trip, ...t } }))} />
        </aside>
      </div>
    </div>
  );
}

const BackLink = () => <Link to="/travel" className="btn-ghost mb-4 -ml-3 inline-flex"><ArrowLeft size={16} /> Back to trips</Link>;

/** What the trip is for: its general purpose and event, then each thing the traveler was asked, answered or not. */
function Purpose({ trip, eventName }) {
  return (
    <section className="panel space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Purpose of the trip</h2>
        <div className="flex flex-wrap gap-1">{trip.purposes.map((p) => <span key={p} className="chip">{p}</span>)}</div>
      </div>
      {eventName && <p className="text-sm text-slate-600">For <span className="font-medium text-slate-900">{eventName}</span></p>}
      <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
        {[...PURPOSE_FIELDS, ['details', 'Details']].map(([k, label]) => {
          const text = String((k === 'details' ? trip.details : trip.purpose?.[k]) || '').trim();
          return (
            <div key={k} className={k === 'outcomes' || k === 'details' ? 'sm:col-span-2' : ''}>
              <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</dt>
              <dd className={`mt-1 text-sm whitespace-pre-wrap break-words ${text ? 'text-slate-800' : 'text-slate-400 italic'}`}>{text || 'Not filled in'}</dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

/** How much of the requester's and the team's estimated month and quarter this one trip is. */
function Share({ trip, totals, month, quarter, teamLabel }) {
  const cost = trip.total_estimate || 0;
  if (!(cost > 0)) return null;
  const pct = (of) => (of > 0 ? `${Math.min(100, Math.round((cost / of) * 100))}%` : '—');
  return (
    <p className="rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-700">
      This trip ({noCents(cost)}) is <b>{pct(totals.month.team.estimated)}</b> of {teamLabel}’s estimated {month} travel
      and <b>{pct(totals.quarter.team.estimated)}</b> of its {quarter} travel.
    </p>
  );
}

function Stat({ label, who, value, note }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className="mt-1 text-2xl font-bold text-slate-900 tabular-nums">{value == null ? '—' : noCents(value)}</div>
      <div className="mt-0.5 text-[11px] text-slate-400">{[who, note].filter(Boolean).join(' · ')}</div>
    </div>
  );
}

/** The trip's cost by line: the estimate, or the actual costs once its estimate is locked. */
function Costs({ trip }) {
  const c = tripCosts(trip);
  const lock = trip.locked_estimate;
  const rows = lock
    ? LOCK_FIELDS.map(([k, label]) => [label, lock.costs?.[k] || 0])
    : [['Airfare', c.airfare], ['Train / Tram', c.train], ['POV', c.pov], ['Car rental', c.car], ['Lodging', c.lodging], ['M&IE', c.mie], ['Events & Other', c.events]];
  return (
    <div className="panel space-y-3">
      <h3 className="section-title flex items-center gap-1.5">{lock ? <><Lock size={13} /> Actual trip costs</> : 'Estimated trip costs'}</h3>
      <dl className="space-y-1.5 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className={`flex justify-between ${v ? 'text-slate-700' : 'text-slate-400'}`}><dt>{k}</dt><dd className="tabular-nums">{usd(v)}</dd></div>
        ))}
      </dl>
      <div className="flex items-center justify-between border-t border-slate-200 pt-3">
        <span className="font-semibold">Total</span>
        <span className="text-xl font-bold text-brand-700 tabular-nums">{usd(lock ? lock.total : c.total)}</span>
      </div>
      {lock?.override != null && <p className="text-xs text-slate-500">The total was entered by hand; the lines add up to {usd(LOCK_FIELDS.reduce((s, [k]) => s + (Number(lock.costs?.[k]) || 0), 0))}.</p>}
    </div>
  );
}
