import { Plus, RefreshCw } from 'lucide-react'
import { ACTIONS, ago, bytes, Guest, KINDS, num, Op, pct, usePoll } from '../api'
import { Bar, Empty, Status, useApp } from '../ui'

type Box = { g: Guest; x: number; y: number; w: number; h: number }
/** Treemap « squarified » : des tuiles proches du carré, donc lisibles. */
function treemap(items: { g: Guest; v: number }[], x: number, y: number, w: number, h: number): Box[] {
  if (!items.length) return []
  const total = items.reduce((s, i) => s + i.v, 0), scale = (w * h) / total, side = Math.min(w, h)
  const worst = (row: typeof items) => { const s = row.reduce((a, i) => a + i.v * scale, 0); return Math.max(...row.map((i) => Math.max((side * side * i.v * scale) / (s * s), (s * s) / (side * side * i.v * scale)))) }
  let n = 1
  while (n < items.length && worst(items.slice(0, n + 1)) <= worst(items.slice(0, n))) n++
  const row = items.slice(0, n), sum = row.reduce((s, i) => s + i.v, 0) * scale, t = sum / side
  let p = 0
  const out = row.map(({ g, v }) => { const l = (v * scale) / t; const b = w >= h ? { g, x, y: y + p, w: t, h: l } : { g, x: x + p, y, w: l, h: t }; p += l; return b })
  return [...out, ...(w >= h ? treemap(items.slice(n), x + t, y, w - t, h) : treemap(items.slice(n), x, y + t, w, h - t))]
}
const heat = (g: Guest) => (g.status !== 'running' ? 'off' : g.cpu == null || g.cpu < 5 ? 'c0' : g.cpu < 25 ? 'c1' : g.cpu < 60 ? 'c2' : g.cpu < 85 ? 'c3' : 'c4')

export function Overview() {
  const { inv, run, hide } = useApp()
  const { data: ops } = usePoll<Op[]>('/operations?limit=6', 10)
  const { data: alerts } = usePoll<any[]>('/alerts', 20)
  if (!inv) return <p className="boot">Lecture de l'infrastructure…</p>
  if (!inv.connections.length) return <><div className="head"><h1>Vue d'ensemble</h1></div><div className="panel"><Empty title="Aucun hyperviseur connecté">Ajoute un Proxmox, un ESXi, un vCenter ou un cluster Nutanix pour voir tes machines ici.</Empty><p style={{ textAlign: 'center', paddingBottom: 26 }}><a className="btn primary" style={{ textDecoration: 'none' }} href="#hyperviseurs"><Plus size={16} />Connecter un hyperviseur</a></p></div></>
  const gs = inv.guests.filter((g) => !g.template), on = gs.filter((g) => g.status === 'running')
  const sum = (f: (g: Guest) => number) => gs.reduce((s, g) => s + f(g), 0)
  const open = alerts?.filter((a) => !a.resolved) ?? [], down = inv.connections.filter((c) => c.ok === false)
  return (
    <>
      <div className="head">
        <div><h1>Vue d'ensemble</h1><p>{down.length ? `${down.length} hyperviseur injoignable.` : 'Tous les hyperviseurs répondent.'} {open.length ? `${open.length} alerte${open.length > 1 ? 's' : ''} en cours.` : 'Aucune alerte en cours.'}</p></div>
        <div className="row"><button className="btn" onClick={() => run('Inventaire actualisé', '/refresh')}><RefreshCw size={16} />Actualiser</button><a className="btn primary" style={{ textDecoration: 'none' }} href="#machines/nouvelle"><Plus size={16} />Créer une machine</a></div>
      </div>
      {down.map((c) => <p key={c.id} className="notice bad">{c.name} : {hide(c.error)} {c.ts && `Dernier état connu ${ago(c.ts)}.`}</p>)}
      <div className="facts">
        <div><b>{on.length}<small> / {gs.length}</small></b><span>machines en marche</span></div>
        <div><b>{sum((g) => g.cpus)}</b><span>vCPU attribués</span></div>
        <div><b>{bytes(sum((g) => g.mem_total))}</b><span>mémoire attribuée</span></div>
        <div><b>{bytes(sum((g) => g.disk_total))}</b><span>disque attribué</span></div>
        <div><b>{inv.nodes.length}</b><span>nœud{inv.nodes.length > 1 ? 's' : ''}, {inv.connections.length} connexion{inv.connections.length > 1 ? 's' : ''}</span></div>
      </div>
      <section className="panel">
        <header><h2>Occupation des nœuds</h2><div className="legend"><span>Surface : mémoire. Couleur : processeur</span><span><i style={{ background: 'var(--t0)' }} />&lt; 5 %</span><span><i style={{ background: 'var(--t1)' }} />&lt; 25 %</span><span><i style={{ background: 'var(--t2)' }} />&lt; 60 %</span><span><i style={{ background: 'var(--t3)' }} />&lt; 85 %</span><span><i style={{ background: 'var(--t4)' }} />plus</span></div></header>
        {inv.nodes.map((n) => {
          const c = inv.connections.find((c) => c.id === n.connection_id)!
          const mine = gs.filter((g) => g.connection_id === n.connection_id && g.node === n.name && g.mem_total).sort((a, b) => b.mem_total - a.mem_total)
          return (
            <div className="host" key={n.connection_id + n.ref}>
              <div><h3>{n.name}</h3><Status s={n.status} /><span className="muted small">{c.name}, {c.info?.product ?? KINDS[c.kind]} {c.info?.version}</span>
                <span className="muted small">{n.cpu == null ? 'Charge du nœud non communiquée à ce compte' : `processeur ${num(n.cpu)} %, mémoire ${num(pct(n.mem_used, n.mem_total))} % de ${bytes(n.mem_total)}`}</span></div>
              {mine.length ? <div className="tiles">{treemap(mine.map((g) => ({ g, v: g.mem_total })), 0, 0, 1000, 330).map(({ g, x, y, w, h }) => (
                <button key={g.ref} className="tile" style={{ left: x / 10 + '%', top: (y / 330) * 100 + '%', width: w / 10 + '%', height: (h / 330) * 100 + '%' }} title={`${g.name} · ${bytes(g.mem_total)} · processeur ${num(g.cpu, 1)} %`} onClick={() => (location.hash = `machines/${g.connection_id}/${encodeURIComponent(g.ref)}`)}>
                  <span className={heat(g)}><b>{g.name}</b><em>{g.status === 'running' ? (g.cpu == null ? 'Charge inconnue' : `${num(g.cpu, 1)} %`) : 'Arrêtée'}</em><em>{bytes(g.mem_total)}</em></span>
                </button>))}</div> : <p className="muted">Aucune machine visible sur ce nœud.</p>}
            </div>)
        })}
      </section>
      <div className="cols">
        <section className="panel"><header><h2>Stockages</h2></header><div className="scroll"><table><thead><tr><th>Nom</th><th>Type</th><th>Occupation</th><th className="r">Libre</th></tr></thead><tbody>
          {inv.storages.map((s) => <tr key={s.connection_id + s.ref}><td><b>{s.name}</b><small>{s.node || (s.shared ? 'Partagé' : '')}</small></td><td>{s.kind}</td><td><Bar value={pct(s.used, s.total)} /></td><td className="r">{bytes(s.total - s.used)}</td></tr>)}
        </tbody></table></div></section>
        <section className="panel"><header><h2>Dernières opérations</h2></header>
          {ops?.length ? <ul className="list">{ops.map((o) => <li key={o.id}><div><b>{ACTIONS[o.action] ?? o.action}</b> {o.target}<p>{o.status === 'running' ? o.message : ago(o.started)}, par {o.username}</p></div><Status s={o.status === 'running' ? 'provisioning' : o.status} text={o.status === 'running' ? 'En cours' : undefined} /></li>)}</ul> : <Empty title="Rien pour le moment">Les créations, arrêts et snapshots apparaîtront ici.</Empty>}
        </section>
      </div>
    </>
  )
}
