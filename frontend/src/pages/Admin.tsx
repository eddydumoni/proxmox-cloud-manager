import { Plus } from 'lucide-react'
import { useState } from 'react'
import { ACTIONS, api, date, num, Op, usePoll, User } from '../api'
import { Check, Field, Form, Modal, Status, useApp } from '../ui'

const ROLES = { user: 'Utilisateur', operator: 'Opérateur', admin: 'Administrateur' }
export function Admin() {
  const { user: me, hide } = useApp()
  const [tab, setTab] = useState('Comptes')
  const users = usePoll<User[]>('/users'), ops = usePoll<Op[]>(tab === 'Opérations' ? '/operations' : null, 5), audit = usePoll<any[]>(tab === 'Journal' ? '/audit' : null, 15)
  const [edit, setEdit] = useState<Partial<User> | null>(null)
  return (
    <>
      <div className="head"><div><h1>Administration</h1><p>Un utilisateur ne voit que ses machines. Un opérateur gère tout le parc. Un administrateur règle aussi les connexions et les comptes.</p></div>{tab === 'Comptes' && <button className="btn primary" onClick={() => setEdit({ role: 'user', quota_guests: 3, quota_cpu: 8, quota_mem_gb: 16, quota_disk_gb: 100, active: true })}><Plus size={16} />Créer un compte</button>}</div>
      <div className="tabs" role="tablist">{['Comptes', 'Opérations', 'Journal'].map((t) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{t}</button>)}</div>
      <section className="panel"><div className="scroll">
        {tab === 'Comptes' && <table><thead><tr><th>Compte</th><th>Rôle</th><th>Machines</th><th>vCPU</th><th>Mémoire</th><th>Disque</th><th>État</th><th /></tr></thead><tbody>{users.data?.map((u) => { const q = (a: number, b: number, s = '') => u.role === 'admin' ? `${num(a, 1)}${s}` : `${num(a, 1)} / ${b}${s}`; return <tr key={u.id}><td><b>{u.username}</b></td><td>{ROLES[u.role]}</td><td>{q(u.used!.guests, u.quota_guests)}</td><td>{q(u.used!.cpu, u.quota_cpu)}</td><td>{q(u.used!.mem_mb / 1024, u.quota_mem_gb, ' Go')}</td><td>{q(u.used!.disk_gb, u.quota_disk_gb, ' Go')}</td><td><Status s={u.active ? 'running' : 'stopped'} text={u.active ? 'Actif' : 'Désactivé'} /></td><td className="r"><button className="btn small" onClick={() => setEdit(u)}>Modifier</button></td></tr> })}</tbody></table>}
        {tab === 'Opérations' && <table><thead><tr><th>Date</th><th>Action</th><th>Machine</th><th>Par</th><th>Durée</th><th>Résultat</th></tr></thead><tbody>{ops.data?.map((o) => <tr key={o.id}><td>{date(o.started)}</td><td>{ACTIONS[o.action] ?? o.action}</td><td><b>{o.target}</b></td><td>{o.username}</td><td>{o.ended ? `${o.ended - o.started} s` : '…'}</td><td><Status s={o.status === 'running' ? 'provisioning' : o.status} text={o.status === 'running' ? 'En cours' : undefined} />{o.status !== 'ok' && <small>{hide(o.message)}</small>}</td></tr>)}</tbody></table>}
        {tab === 'Journal' && <table><thead><tr><th>Date</th><th>Compte</th><th>Action</th><th>Cible</th><th>Adresse</th></tr></thead><tbody>{audit.data?.map((a) => <tr key={a.id}><td>{date(a.ts)}</td><td>{a.username}</td><td>{a.action}</td><td>{hide(a.target)}</td><td>{hide(a.ip)}</td></tr>)}</tbody></table>}
      </div></section>
      {edit && <UserForm u={edit} self={edit.id === me.id} onClose={() => setEdit(null)} onDone={() => { setEdit(null); users.reload() }} />}
    </>
  )
}
function UserForm({ u, self, onClose, onDone }: { u: Partial<User>; self: boolean; onClose: () => void; onDone: () => void }) {
  const { run } = useApp()
  const [f, set] = useState({ username: u.username ?? '', password: '', role: u.role!, active: u.active!, quota_guests: u.quota_guests!, quota_cpu: u.quota_cpu!, quota_mem_gb: u.quota_mem_gb!, quota_disk_gb: u.quota_disk_gb! })
  return <Modal title={u.id ? `Compte ${u.username}` : 'Créer un compte'} onClose={onClose}><Form label="Enregistrer" onSubmit={async () => { const { username, active, password, ...r } = f; await (u.id ? api('/users/' + u.id, 'PATCH', { ...r, active, ...(password ? { password } : {}) }) : api('/users', 'POST', { username, password, ...r })); onDone() }}>
    {!u.id && <Field label="Identifiant"><input autoFocus required pattern="[A-Za-z0-9._\-]{2,64}" autoComplete="off" value={f.username} onChange={(e) => set({ ...f, username: e.target.value })} /></Field>}
    <Field label="Mot de passe" hint={u.id ? 'Vide : inchangé' : '12 caractères au minimum'}><input type="password" autoComplete="new-password" required={!u.id} minLength={12} value={f.password} onChange={(e) => set({ ...f, password: e.target.value })} /></Field>
    <Field label="Rôle"><select disabled={self} value={f.role} onChange={(e) => set({ ...f, role: e.target.value as any })}>{Object.entries(ROLES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
    {f.role !== 'admin' && <div className="grid2">{([['quota_guests', 'Machines'], ['quota_cpu', 'vCPU'], ['quota_mem_gb', 'Mémoire (Go)'], ['quota_disk_gb', 'Disque (Go)']] as const).map(([k, l]) => <Field key={k} label={'Quota : ' + l}><input type="number" min={0} value={f[k]} onChange={(e) => set({ ...f, [k]: +e.target.value })} /></Field>)}</div>}
    {u.id && !self && <><Check label="Compte actif" value={f.active} onChange={(active) => set({ ...f, active })} /><button type="button" className="btn small" onClick={async () => { if (await run('Compte supprimé', '/users/' + u.id, undefined, 'DELETE')) onDone() }}>Supprimer le compte</button></>}</Form></Modal>
}
