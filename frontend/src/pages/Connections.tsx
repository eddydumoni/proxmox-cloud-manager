import { Lock, LockOpen, Plus } from 'lucide-react'
import { useState } from 'react'
import { ago, api, Conn, Kind, KINDS, usePoll } from '../api'
import { Check, Empty, Field, Form, Modal, Status, useApp } from '../ui'

const HELP: Record<Kind, { port: number; user: string; ph: string; secret: string; tip: string }> = {
  proxmox: { port: 8006, user: 'Identifiant du jeton', ph: 'utilisateur@domaine!pcm', secret: 'Secret du jeton', tip: "Dans Proxmox : Centre de données > Jetons d'API > Ajouter. Décoche « Séparation des privilèges » pour que le jeton ait les mêmes droits que ton compte." },
  vmware: { port: 443, user: 'Utilisateur', ph: 'root ou administrator@vsphere.local', secret: 'Mot de passe', tip: "ESXi autonome ou vCenter. Avec la licence ESXi gratuite, l'API est en lecture seule." },
  nutanix: { port: 9440, user: 'Utilisateur Prism', ph: 'admin', secret: 'Mot de passe', tip: "Indique l'adresse de Prism Element (pas Prism Central)." },
}
export function Connections() {
  const { admin, hide } = useApp()
  const { data, reload } = usePoll<Conn[]>('/connections', 15)
  const [edit, setEdit] = useState<Partial<Conn> | null>(null)
  return (
    <>
      <div className="head"><div><h1>Hyperviseurs</h1><p>Chaque connexion est testée avant d'être enregistrée. Les secrets sont chiffrés et ne ressortent jamais de l'API.</p></div>{admin && <button className="btn primary" onClick={() => setEdit({ kind: 'proxmox', protected: true, enabled: true })}><Plus size={16} />Connecter un hyperviseur</button>}</div>
      <section className="panel">{data?.length ? <div className="scroll"><table><thead><tr><th>Nom</th><th>Produit</th><th>Adresse</th><th>État</th><th>Machines</th><th>Protection</th>{admin && <th />}</tr></thead><tbody>{data.map((c) => (
        <tr key={c.id}><td><b>{c.name}</b><small>{hide(c.username)}</small></td><td>{c.info?.product ?? KINDS[c.kind]}<small>{c.info?.version}</small></td><td>{hide(c.host)}:{c.port}<small>{c.fingerprint ? 'Certificat épinglé' : 'Certificat vérifié'}</small></td>
          <td><Status s={!c.enabled ? 'stopped' : c.ok === false ? 'offline' : c.ok ? 'online' : 'pending'} text={!c.enabled ? 'En pause' : c.ok == null ? 'Lecture' : undefined} /><small>{c.error ? hide(c.error) : c.ts && `Lu ${ago(c.ts)}`}</small>{!!c.info?.missing?.length && <small>Droits absents : {c.info.missing.join(', ')}</small>}</td><td>{c.guests}</td>
          <td><span className={'tag ' + (c.protected ? 'ok' : 'warn')}>{c.protected ? <Lock size={13} /> : <LockOpen size={13} />}{c.protected ? 'Existant protégé' : 'Tout modifiable'}</span></td>{admin && <td className="r"><button className="btn small" onClick={() => setEdit(c)}>Modifier</button></td>}</tr>))}</tbody></table></div>
        : data && <Empty title="Aucun hyperviseur">Commence par ton Proxmox. Il faut son adresse et un jeton API.</Empty>}</section>
      {edit && <ConnForm c={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); reload() }} />}
    </>
  )
}
function ConnForm({ c, onClose, onDone }: { c: Partial<Conn>; onClose: () => void; onDone: () => void }) {
  const { reload, run } = useApp()
  const [f, set] = useState({ name: c.name ?? '', kind: c.kind as Kind, host: c.host ?? '', port: c.port ?? HELP[c.kind!].port, username: c.username ?? '', secret: '', pool: c.pool ?? '', protected: c.protected!, enabled: c.enabled! })
  const [fp, setFp] = useState<{ fingerprint: string; changed: boolean } | null>(null)
  const [gone, setGone] = useState(false)
  const h = HELP[f.kind]
  return (
    <Modal wide title={c.id ? `Modifier ${c.name}` : 'Connecter un hyperviseur'} onClose={onClose}>
      <Form label={fp ? 'Approuver ce certificat et connecter' : 'Tester et enregistrer'} onSubmit={async () => {
        try { await api('/connections' + (c.id ? '/' + c.id : ''), c.id ? 'PUT' : 'POST', { ...f, pool: f.pool || null, fingerprint: fp?.fingerprint }); reload(); onDone() }
        catch (e: any) { if (e.status === 428) setFp(e.detail); else throw e }
      }}>
        {!c.id && <div className="choice">{(Object.keys(KINDS) as Kind[]).map((k) => <button type="button" key={k} aria-pressed={f.kind === k} onClick={() => { set({ ...f, kind: k, port: HELP[k].port, username: '' }); setFp(null) }}>{KINDS[k]}</button>)}</div>}
        <p className="notice" style={{ marginBottom: 14 }}>{h.tip}</p>
        <Field label="Nom"><input required placeholder="Lab principal" value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} /></Field>
        <div className="grid2"><Field label="Adresse" hint="Sans https://"><input required pattern="[A-Za-z0-9.:_\-]+" placeholder="192.0.2.10" value={f.host} onChange={(e) => { set({ ...f, host: e.target.value }); setFp(null) }} /></Field><Field label="Port"><input type="number" required value={f.port} onChange={(e) => { set({ ...f, port: +e.target.value }); setFp(null) }} /></Field>
          <Field label={h.user}><input required autoComplete="off" placeholder={h.ph} value={f.username} onChange={(e) => set({ ...f, username: e.target.value })} /></Field><Field label={h.secret} hint={c.id ? 'Vide : inchangé' : undefined}><input type="password" autoComplete="new-password" required={!c.id} value={f.secret} onChange={(e) => set({ ...f, secret: e.target.value })} /></Field></div>
        {f.kind === 'proxmox' && <Field label="Pool pour les nouvelles machines (facultatif)" hint="Obligatoire si ton compte est limité à un pool."><input value={f.pool} onChange={(e) => set({ ...f, pool: e.target.value })} /></Field>}
        <Check label="Protéger les machines existantes" hint="Le portail ne pourra arrêter, modifier ou supprimer que les machines qu'il a créées." value={f.protected} onChange={(v) => set({ ...f, protected: v })} />
        {c.id && <Check label="Connexion active" value={f.enabled} onChange={(v) => set({ ...f, enabled: v })} />}
        {fp && <div className={'notice ' + (fp.changed ? 'bad' : 'warn')} role="alert"><div><b>{fp.changed ? 'Le certificat a changé depuis la dernière connexion.' : "Ce serveur utilise un certificat que l'ordinateur ne connaît pas."}</b><p className="small">Compare cette empreinte SHA-256 avec celle affichée par l'hyperviseur (Proxmox : nœud, Système, Certificats) avant d'approuver :</p><code style={{ overflowWrap: 'anywhere', fontSize: 13 }}>{fp.fingerprint}</code></div></div>}
        {c.id && <div style={{ marginTop: 12 }}>{gone ? <span className="row"><span>Retirer {c.name} du portail ? Les machines restent en place.</span><button type="button" className="btn small danger" onClick={async () => { if (await run('Hyperviseur retiré', '/connections/' + c.id, undefined, 'DELETE')) onDone() }}>Retirer</button></span> : <button type="button" className="btn small" onClick={() => setGone(true)}>Retirer du portail</button>}</div>}
      </Form>
    </Modal>
  )
}
