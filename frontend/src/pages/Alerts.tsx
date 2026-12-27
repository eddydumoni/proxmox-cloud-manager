import { Plus } from 'lucide-react'
import { useState } from 'react'
import { ago, api, date, usePoll } from '../api'
import { Check, Empty, Field, Form, Modal, Status, useApp } from '../ui'

const METRIC: Record<string, string> = { cpu: 'Processeur', mem: 'Mémoire', disk: 'Disque de la machine', storage: 'Stockage', stopped: 'Arrêt inattendu', connection: 'Hyperviseur injoignable' }
export function Alerts() {
  const { admin, hide, run } = useApp()
  const { data: al } = usePoll<any[]>('/alerts', 15)
  const rules = usePoll<any[]>('/rules'), ch = usePoll<any[]>(admin ? '/channels' : null)
  const [rule, setRule] = useState<any>(null), [add, setAdd] = useState(false)
  const open = al?.filter((a) => !a.resolved) ?? [], past = al?.filter((a) => a.resolved) ?? []
  return (
    <>
      <div className="head"><div><h1>Alertes</h1><p>Chaque règle attend un délai avant d'alerter, pour ignorer les pics passagers.</p></div></div>
      <section className="panel"><header><h2>En cours</h2></header>{open.length ? <ul className="list">{open.map((a) => <li key={a.id}><div><b>{hide(a.message)}</b><p>{a.rule}, depuis {ago(a.since).replace('il y a ', '')}</p></div><span className={'tag ' + (a.severity === 'critical' ? 'crit' : 'warn')}>{a.severity === 'critical' ? 'Critique' : 'Attention'}</span></li>)}</ul> : <Empty title="Aucune alerte">Toutes les règles sont respectées.</Empty>}</section>
      <div className="cols">
        <section className="panel"><header><h2>Règles</h2>{admin && <button className="btn small" onClick={() => setRule({ name: '', metric: 'cpu', threshold: 90, minutes: 5, severity: 'warning', enabled: true })}><Plus size={14} />Ajouter</button>}</header>
          <div className="scroll"><table><thead><tr><th>Nom</th><th>Condition</th><th>Délai</th><th>État</th></tr></thead><tbody>{rules.data?.map((r) => <tr key={r.id} className={admin ? 'click' : ''} onClick={() => admin && setRule(r)}><td>{admin ? <button className="link">{r.name}</button> : <b>{r.name}</b>}</td><td>{METRIC[r.metric]}{!['stopped', 'connection'].includes(r.metric) && ` ≥ ${r.threshold} %`}</td><td>{r.minutes} min</td><td><Status s={r.enabled ? 'running' : 'stopped'} text={r.enabled ? 'Active' : 'En pause'} /></td></tr>)}</tbody></table></div></section>
        <div className="stack">
          {admin && <section className="panel"><header><h2>Envoi des alertes</h2><button className="btn small" onClick={() => setAdd(true)}><Plus size={14} />Ajouter</button></header>
            {ch.data?.length ? <ul className="list">{ch.data.map((c) => <li key={c.id}><div><b>{c.name}</b><p>{{ telegram: 'Telegram', ntfy: 'ntfy', webhook: 'Webhook' }[c.kind as string]}</p></div><button className="btn small" onClick={async () => { if (await run('Canal retiré', '/channels/' + c.id, undefined, 'DELETE')) ch.reload() }}>Retirer</button></li>)}</ul> : <Empty title="Alertes visibles ici seulement">Ajoute Telegram, ntfy ou un webhook pour être prévenu ailleurs.</Empty>}</section>}
          <section className="panel"><header><h2>Résolues</h2></header>{past.length ? <ul className="list">{past.slice(0, 8).map((a) => <li key={a.id}><div><b>{a.target}</b><p>{a.rule}, résolue le {date(a.resolved)}</p></div></li>)}</ul> : <Empty title="Aucune alerte passée" />}</section>
        </div>
      </div>
      {rule && <RuleForm r={rule} onClose={() => setRule(null)} onDone={() => { setRule(null); rules.reload() }} />}
      {add && <ChannelForm onClose={() => setAdd(false)} onDone={() => { setAdd(false); ch.reload() }} />}
    </>
  )
}
function RuleForm({ r, onClose, onDone }: { r: any; onClose: () => void; onDone: () => void }) {
  const { run } = useApp()
  const [f, set] = useState(r)
  return <Modal title={r.id ? 'Modifier la règle' : 'Nouvelle règle'} onClose={onClose}><Form label="Enregistrer" onSubmit={async () => { await api('/rules' + (r.id ? '/' + r.id : ''), r.id ? 'PUT' : 'POST', f); onDone() }}>
    <Field label="Nom"><input required value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} /></Field>
    <div className="grid2"><Field label="Surveiller"><select value={f.metric} onChange={(e) => set({ ...f, metric: e.target.value })}>{Object.entries(METRIC).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
      {!['stopped', 'connection'].includes(f.metric) && <Field label="Seuil (%)"><input type="number" min={1} max={100} value={f.threshold} onChange={(e) => set({ ...f, threshold: +e.target.value })} /></Field>}
      <Field label="Pendant (minutes)"><input type="number" min={0} value={f.minutes} onChange={(e) => set({ ...f, minutes: +e.target.value })} /></Field><Field label="Gravité"><select value={f.severity} onChange={(e) => set({ ...f, severity: e.target.value })}><option value="warning">Attention</option><option value="critical">Critique</option></select></Field></div>
    <Check label="Active" value={f.enabled} onChange={(enabled) => set({ ...f, enabled })} />
    {r.id && <button type="button" className="btn small" onClick={async () => { if (await run('Règle supprimée', '/rules/' + r.id, undefined, 'DELETE')) onDone() }}>Supprimer la règle</button>}</Form></Modal>
}
function ChannelForm({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, set] = useState({ name: 'Telegram', kind: 'telegram', token: '', chat_id: '', url: '' })
  return <Modal title="Recevoir les alertes" onClose={onClose}><Form label="Envoyer un test et enregistrer" onSubmit={async () => { await api('/channels', 'POST', f); onDone() }}>
    <div className="grid2"><Field label="Service"><select value={f.kind} onChange={(e) => set({ ...f, kind: e.target.value, name: e.target.selectedOptions[0].text })}><option value="telegram">Telegram</option><option value="ntfy">ntfy</option><option value="webhook">Webhook</option></select></Field><Field label="Nom"><input required value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} /></Field></div>
    {f.kind === 'telegram' ? <><Field label="Jeton du bot" hint="Donné par @BotFather. Il est chiffré avant d'être enregistré."><input type="password" autoComplete="off" required value={f.token} onChange={(e) => set({ ...f, token: e.target.value })} /></Field><Field label="Identifiant de discussion"><input required value={f.chat_id} onChange={(e) => set({ ...f, chat_id: e.target.value })} /></Field></> : <Field label="Adresse"><input type="url" required placeholder="https://" value={f.url} onChange={(e) => set({ ...f, url: e.target.value })} /></Field>}</Form></Modal>
}
