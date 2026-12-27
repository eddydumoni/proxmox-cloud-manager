import { Plus } from 'lucide-react'
import { useState } from 'react'
import { api, date, num, usePoll } from '../api'
import { Check, Empty, Field, Form, Modal, Status, useApp } from '../ui'
import { AccessFields, blank, SpecFields } from './Guests'

type Offer = { id: number; name: string; description: string; connection_id: number; spec: typeof blank; approval: boolean; max_days: number; enabled: boolean }

export function Catalog() {
  const { admin, staff, user, inv, run } = useApp()
  const offers = usePoll<Offer[]>('/offers'), reqs = usePoll<any[]>('/requests', 5)
  const [ask, setAsk] = useState<Offer | null>(null), [edit, setEdit] = useState<Partial<Offer> | null>(null), [no, setNo] = useState<any>(null)
  const mine = inv?.guests.filter((g) => g.managed?.owner === user.username) ?? []
  const decide = async (id: number, approve: boolean, comment = '') => { if (await run(approve ? 'Demande acceptée' : 'Demande refusée', `/requests/${id}/decision`, { approve, comment })) reqs.reload() }
  return (
    <>
      <div className="head"><div><h1>Libre-service</h1><p>Choisis une offre, donne un nom, et la machine est créée automatiquement, dès validation si l'offre en demande une.</p></div>{admin && <button className="btn primary" onClick={() => setEdit({ name: '', description: '', approval: true, max_days: 30, enabled: true })}><Plus size={16} />Nouvelle offre</button>}</div>
      {!admin && <div className="panel quota"><div><span className="muted">Machines</span> <b>{mine.length} sur {user.quota_guests}</b></div><div><span className="muted">vCPU</span> <b>{mine.reduce((s, g) => s + g.cpus, 0)} sur {user.quota_cpu}</b></div><div><span className="muted">Mémoire</span> <b>{num(mine.reduce((s, g) => s + g.mem_total, 0) / 2 ** 30, 1)} sur {user.quota_mem_gb} Go</b></div><div><span className="muted">Disque</span> <b>{num(mine.reduce((s, g) => s + g.disk_total, 0) / 2 ** 30)} sur {user.quota_disk_gb} Go</b></div></div>}
      {offers.data?.length ? <div className="offers">{offers.data.map((o) => (
        <article key={o.id} className="panel offer"><div><h2>{o.name}</h2><p className="muted">{o.description}</p></div>
          <div className="spec"><div><b>{o.spec.cpus}</b><small>vCPU</small></div><div><b>{num(o.spec.mem_mb / 1024, 1)}</b><small>Go de mémoire</small></div><div><b>{o.spec.disk_gb}</b><small>Go de disque</small></div></div>
          <p className="small muted">{o.spec.type === 'ct' ? 'Conteneur Linux' : 'VM'}, {o.max_days} jours au maximum, {o.approval ? 'avec validation' : 'création immédiate'}{!o.enabled && ', masquée'}</p>
          <div className="row"><button className="btn primary" disabled={!o.enabled} onClick={() => setAsk(o)}>Demander</button>{admin && <button className="btn" onClick={() => setEdit(o)}>Modifier</button>}</div></article>))}</div>
        : offers.data && <div className="panel"><Empty title="Le catalogue est vide">{admin ? 'Crée une première offre, par exemple un conteneur Debian de 1 Go.' : "L'administrateur n'a pas encore publié d'offre."}</Empty></div>}
      <section className="panel"><header><h2>{staff ? 'Demandes' : 'Mes demandes'}</h2></header>
        {reqs.data?.length ? <div className="scroll"><table><thead><tr><th>Machine</th><th>Offre</th>{staff && <th>Demandeur</th>}<th>Durée</th><th>Date</th><th>État</th>{staff && <th />}</tr></thead><tbody>{reqs.data.map((r) => (
          <tr key={r.id}><td><b>{r.name}</b><small>{r.reason}</small></td><td>{r.offer}</td>{staff && <td>{r.username}</td>}<td>{r.days} j</td><td>{date(r.created)}</td><td><Status s={r.status} />{r.comment && <small>{r.comment}</small>}</td>
            {staff && <td className="r">{r.status === 'pending' && <span className="row" style={{ justifyContent: 'flex-end', flexWrap: 'nowrap' }}><button className="btn small" onClick={() => setNo(r)}>Refuser</button><button className="btn small primary" onClick={() => decide(r.id, true)}>Accepter</button></span>}</td>}</tr>))}</tbody></table></div> : <Empty title="Aucune demande" />}
      </section>
      {ask && <Ask o={ask} onClose={() => setAsk(null)} onDone={() => { setAsk(null); reqs.reload() }} />}
      {edit && <Edit o={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); offers.reload() }} />}
      {no && <Reject r={no} onClose={() => setNo(null)} go={async (c) => { await decide(no.id, false, c); setNo(null) }} />}
    </>
  )
}
function Reject({ r, onClose, go }: { r: any; onClose: () => void; go: (c: string) => Promise<void> }) {
  const [c, set] = useState('')
  return <Modal title={`Refuser la demande de ${r.username} ?`} onClose={onClose}><Form danger label="Refuser la demande" onSubmit={() => go(c)}><Field label="Motif, visible par le demandeur"><textarea value={c} onChange={(e) => set(e.target.value)} /></Field></Form></Modal>
}
function Ask({ o, onClose, onDone }: { o: Offer; onClose: () => void; onDone: () => void }) {
  const { toast } = useApp()
  const [f, set] = useState({ name: '', reason: '', days: Math.min(30, o.max_days), password: '', ssh_key: '' })
  return <Modal title={`Demander « ${o.name} »`} onClose={onClose}><Form label={o.approval ? 'Envoyer la demande' : 'Créer ma machine'} onSubmit={async () => { await api('/requests', 'POST', { ...f, offer_id: o.id }); toast('ok', o.approval ? 'Demande envoyée' : 'Création lancée'); onDone() }}>
    <div className="grid2"><Field label="Nom de la machine" hint="Lettres, chiffres et tirets"><input autoFocus required pattern="[A-Za-z0-9]([A-Za-z0-9\-]{0,61}[A-Za-z0-9])?" value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} /></Field><Field label="Durée (jours)" hint={`${o.max_days} au maximum`}><input type="number" min={1} max={o.max_days} value={f.days} onChange={(e) => set({ ...f, days: +e.target.value })} /></Field></div>
    {o.approval && <Field label="À quoi va-t-elle servir ?"><textarea value={f.reason} onChange={(e) => set({ ...f, reason: e.target.value })} /></Field>}{o.spec.type === 'ct' && <AccessFields v={f} set={set} />}</Form></Modal>
}
function Edit({ o, onClose, onDone }: { o: Partial<Offer>; onClose: () => void; onDone: () => void }) {
  const { inv, run } = useApp()
  const conns = inv!.connections.filter((c) => c.ok)
  const [f, set] = useState({ name: o.name!, description: o.description!, approval: o.approval!, max_days: o.max_days!, enabled: o.enabled!, connection_id: o.connection_id ?? conns[0]?.id })
  const [s, setS] = useState({ ...blank, ...o.spec, ...(o.spec || conns[0]?.features.includes('ct') ? {} : { type: 'vm' }) })
  if (!conns.length) return <Modal title="Offre" onClose={onClose}><Empty title="Aucun hyperviseur joignable" /></Modal>
  return <Modal wide title={o.id ? "Modifier l'offre" : 'Nouvelle offre'} onClose={onClose}><Form label="Enregistrer l'offre" onSubmit={async () => { await api('/offers' + (o.id ? '/' + o.id : ''), o.id ? 'PUT' : 'POST', { ...f, spec: { ...s, name: '' } }); onDone() }}>
    <div className="grid2"><Field label="Nom"><input autoFocus required value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} /></Field><Field label="Durée maximale (jours)"><input type="number" min={1} value={f.max_days} onChange={(e) => set({ ...f, max_days: +e.target.value })} /></Field></div>
    <Field label="Description"><input value={f.description} onChange={(e) => set({ ...f, description: e.target.value })} /></Field>
    {conns.length > 1 && <Field label="Hyperviseur"><select value={f.connection_id} onChange={(e) => { const id = +e.target.value; set({ ...f, connection_id: id }); setS({ ...blank, type: conns.find((c) => c.id === id)!.features.includes('ct') ? 'ct' : 'vm' }) }}>{conns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>}
    <SpecFields key={f.connection_id} cid={f.connection_id!} s={s} set={setS} />
    <Check label="Demander une validation" hint="Un opérateur accepte ou refuse chaque demande." value={f.approval} onChange={(approval) => set({ ...f, approval })} /><Check label="Visible dans le catalogue" value={f.enabled} onChange={(enabled) => set({ ...f, enabled })} />
    {o.id && <button type="button" className="btn small" onClick={async () => { if (await run('Offre supprimée', '/offers/' + o.id, undefined, 'DELETE')) onDone() }}>Supprimer l'offre</button>}</Form></Modal>
}
