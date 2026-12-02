import { useApi } from '../lib/data.js';
import { fullName } from '../lib/format.js';

/** People who can direct a pipeline ticket: everyone on the BD team, plus whoever the ticket already names. */
function useDirectors(currentId) {
  const users = useApi('/users');
  const all = users.data?.users || [];
  return all.filter((u) => u.teams?.some((t) => t.name === 'BD') || u.id === currentId);
}

/**
 * The BD director, territory, projected close date (Pipedrive's expected close date) and Projected PO date (KIT's own), for a
 * form. value: { bd_director_id, territory_id, projected_win_date, win_date_undetermined, po_date, last_win_date }. Marking the
 * close date undetermined clears it; unmarking it puts back the date it had (`last_win_date`, which the ticket remembers).
 */
export function AssignmentFields({ value, onChange }) {
  const directors = useDirectors(Number(value.bd_director_id) || null);
  const territories = useApi('/territories').data?.territories || [];
  return (
    <>
      <div>
        <label className="label">BD director</label>
        <select className="input" value={value.bd_director_id ?? ''} onChange={(e) => onChange({ ...value, bd_director_id: e.target.value })}>
          <option value="">Unassigned</option>
          {directors.map((u) => <option key={u.id} value={u.id}>{fullName(u)}</option>)}
        </select>
      </div>
      <div>
        <label className="label">Territory</label>
        <select className="input" value={value.territory_id ?? ''} onChange={(e) => onChange({ ...value, territory_id: e.target.value })}>
          <option value="">No territory</option>
          {territories.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </div>
      <div>
        <label className="label">Projected close date</label>
        <input type="date" className="input" value={value.projected_win_date || ''} disabled={!!value.win_date_undetermined}
          onChange={(e) => onChange({ ...value, projected_win_date: e.target.value })} />
      </div>
      <div>
        <label className="label">Projected PO date</label>
        <input type="date" className="input" value={value.po_date || ''} onChange={(e) => onChange({ ...value, po_date: e.target.value })} />
      </div>
      <label className="col-span-2 flex items-center gap-2 text-sm text-slate-600">
        <input type="checkbox" className="accent-brand-600" checked={!!value.win_date_undetermined}
          onChange={(e) => onChange(e.target.checked
            ? { ...value, win_date_undetermined: true, projected_win_date: '', last_win_date: value.projected_win_date || value.last_win_date || '' }
            : { ...value, win_date_undetermined: false, projected_win_date: value.projected_win_date || value.last_win_date || '' })} />
        Close date undetermined
      </label>
    </>
  );
}
