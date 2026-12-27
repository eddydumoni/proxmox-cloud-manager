import { Play, Plus } from 'lucide-react'
import { useState } from 'react'
import { ago, api, bytes, date, usePoll } from '../api'
import { Check, Empty, Field, Form, Modal, Status, useApp } from '../ui'

type Pol = { id: number; name: string; connection_id: number; refs: string[]; every_hours: number; keep: number; enabled: boolean; last_run: number }
export function Backups() {
  const { inv, run, toast, reload } = useApp()
  const { data: b, error } = usePoll<any[]>('/backups', 60)
  const pol = usePoll<Pol[]>('/policies', 15)
  const [edit, setEdit] = useState<Partial<Pol> | null>(null)
  const conn = (id: number) => inv?.connections.find((c) => c.id === id)?.name ?? ''
  const name = (p: Pol, r: string) => inv?.guests.find((g) => g.connection_id === p.connection_id && g.ref === r)?.name ?? r
  return (
    <>
      <div className="head"><div><h1>Protection</h1><p>Snapshots planifiés pour revenir vite en arrière, sauvegardes pour survivre à la perte d'un disque. Un snapshot reste sur le même stockage : il ne remplace pas une sauvegarde.</p></div><button className="btn primary" onClick={() => setEdit({ name: '', refs: [], every_hours: 24, keep: 3, enabled: true, connection_id: inv?.connections[0]?.id })}><Plus size={16} />Planifier des snapshots</button></div>
      <section className="panel"><header><h2>Snapshots planifiés</h2></header>
        {pol.data?.length ? <div className="scroll"><table><thead><tr><th>Nom</th><th>Machines</th><th>Fréquence</th><th>Conservés</th><th>Dernier passage</th><th /></tr></thead><tbody>{pol.data.map((p) => (
          <tr key={p.id}><td><b>{p.name}</b><small>{conn(p.connection_id)}{!p.enabled && ', en pause'}</small></td><td>{p.refs.map((r) => name(p, r)).join(', ')}</td><td>{p.every_hours % 24 ? `Toutes les ${p.every_hours} h` : p.every_hours === 24 ? 'Chaque jour' : `Tous les ${p.every_hours / 24} j`}</td><td>{p.keep}</td><td>{p.last_run ? ago(p.last_run) : 'Jamais'}</td>
            <td className="r"><span className="row" style={{ justifyContent: 'flex-end', flexWrap: 'nowrap' }}><button className="btn small" onClick={async () => { try { const r = await api(`/policies/${p.id}/run`, 'POST'); toast('ok', p.name, `${r.operations.length} snapshot lancé${r.operations.length > 1 ? 's' : ''}`); pol.reload(); setTimeout(reload, 4000) } catch (e: any) { toast('error', p.name, e.message) } }}><Play size={13} />Lancer</button><button className="btn small" onClick={() => setEdit(p)}>Modifier</button></span></td></tr>))}</tbody></table></div>
          : <Empty title="Aucune planification">Choisis des machines, une fréquence et le nombre de snapshots à garder. Les plus anciens sont supprimés automatiquement, jamais ceux que tu as pris à la main.</Empty>}</section>
      {error && <p className="notice bad">{error}</p>}
      {!b && !error && <p className="muted">Lecture des sauvegardes…</p>}
      {b?.map((c) => (
        <section className="panel" key={c.connection_id}><header><h2>Sauvegardes, {c.name}</h2>{c.storages.map((s: any) => <span key={s.id} className="tag">{s.id} : {bytes(s.total - s.used)} libres</span>)}</header>
          {!c.supported ? <Empty title="Non disponible par cette API">{c.kind === 'vmware' ? 'vSphere ne sauvegarde pas lui-même : il faut un outil dédié, comme Veeam.' : 'Les Protection Domains Nutanix se gèrent dans Prism.'}</Empty>
            : !c.storages.length ? <div className="pad"><p className="notice warn">Aucun stockage de sauvegarde n'est accessible à ce compte. {c.guests.length} machines n'ont donc pas de sauvegarde Proxmox connue. Demande à l'administrateur un stockage de type « backup » ou un Proxmox Backup Server.</p></div>
              : <div className="scroll"><table><thead><tr><th>Machine</th><th>Dernière sauvegarde</th><th>État</th><th /></tr></thead><tbody>{c.guests.map((g: any) => { const old = !g.last || Date.now() / 1000 - g.last > 7 * 86400; return <tr key={g.ref}><td><b>{g.name}</b></td><td>{g.last ? `${date(g.last)}, ${ago(g.last)}` : 'Aucune'}</td><td><Status s={!g.last ? 'error' : old ? 'pending' : 'ok'} text={!g.last ? 'Jamais sauvegardée' : old ? 'Plus de 7 jours' : 'À jour'} /></td><td className="r"><button className="btn small" onClick={() => run(`Sauvegarde de ${g.name}`, '/guests/backup', { connection_id: c.connection_id, ref: g.ref, storage: c.storages[0].id })}>Sauvegarder</button></td></tr> })}</tbody></table></div>}
        </section>))}
      {edit && <PolicyForm p={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); pol.reload() }} />}
    </>
  )
}
function PolicyForm({ p, onClose, onDone }: { p: Partial<Pol>; onClose: () => void; onDone: () => void }) {
  const { inv, run } = useApp()
  const [f, set] = useState({ name: p.name!, connection_id: p.connection_id!, refs: p.refs!, every_hours: p.every_hours!, keep: p.keep!, enabled: p.enabled! })
  const gs = inv?.guests.filter((g) => g.connection_id === f.connection_id && !g.template) ?? []
  return <Modal wide title={p.id ? 'Modifier la planification' : 'Planifier des snapshots'} onClose={onClose}><Form disabled={!f.refs.length} label="Enregistrer" onSubmit={async () => { await api('/policies' + (p.id ? '/' + p.id : ''), p.id ? 'PUT' : 'POST', f); onDone() }}>
    <Field label="Nom"><input autoFocus required value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} /></Field>
    {inv!.connections.length > 1 && <Field label="Hyperviseur"><select value={f.connection_id} onChange={(e) => set({ ...f, connection_id: +e.target.value, refs: [] })}>{inv!.connections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>}
    <Field label="Machines"><span /></Field><div className="grid3" style={{ marginTop: -14 }}>{gs.map((g) => <Check key={g.ref} label={g.name} value={f.refs.includes(g.ref)} onChange={(v) => set({ ...f, refs: v ? [...f.refs, g.ref] : f.refs.filter((r) => r !== g.ref) })} />)}</div>
    <div className="grid2"><Field label="Fréquence"><select value={f.every_hours} onChange={(e) => set({ ...f, every_hours: +e.target.value })}>{[[1, 'Toutes les heures'], [6, 'Toutes les 6 heures'], [12, 'Toutes les 12 heures'], [24, 'Chaque jour'], [168, 'Chaque semaine']].map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></Field><Field label="Snapshots conservés"><input type="number" min={1} max={30} value={f.keep} onChange={(e) => set({ ...f, keep: +e.target.value })} /></Field></div>
    <Check label="Active" hint="Le premier passage a lieu dans la minute qui suit." value={f.enabled} onChange={(enabled) => set({ ...f, enabled })} />
    {p.id && <button type="button" className="btn small" onClick={async () => { if (await run('Planification supprimée', '/policies/' + p.id, undefined, 'DELETE')) onDone() }}>Supprimer la planification</button>}</Form></Modal>
}
