import { Plus, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { ACTIONS, ago, bytes, Guest, key, KINDS, num, Op, open, pct, Trends, usePoll } from '../api'
import { Bar, Empty, Line, Os, Ring, Skeleton, Spark, Status, useApp } from '../ui'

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

type Metric = 'cpu' | 'mem'
const STEPS: Record<Metric, number[]> = { cpu: [2, 10, 50, 80], mem: [25, 50, 75, 90] }
const value = (g: Guest, m: Metric) => (g.status !== 'running' ? null : m === 'cpu' ? g.cpu : g.mem_host_view ? null : pct(g.mem_used, g.mem_total))
const heat = (g: Guest, m: Metric) => { const v = value(g, m); return g.status !== 'running' ? 'off' : v == null ? 'na' : 'c' + STEPS[m].filter((s) => v >= s).length }

/** Moyenne du parc à chaque instant, pondérée par la taille des machines. */
function fleet(tr: Trends | null, gs: Guest[], m: Metric) {
  if (!tr) return []
  const n = Object.values(tr.guests)[0]?.[m].length ?? 0
  return Array.from({ length: n }, (_, i) => {
    let sum = 0, weight = 0
    for (const g of gs) { const v = tr.guests[key(g)]?.[m][i], w = m === 'cpu' ? g.cpus : g.mem_total; if (v != null) { sum += v * w; weight += w } }
    return { t: tr.start + i * tr.step, [m]: weight ? sum / weight : null } as { t: number; [k: string]: number | null }
  })
}

export function Overview() {
  const { inv, trends, traits, run, hide } = useApp()
  const { data: ops } = usePoll<Op[]>('/operations?limit=6', 10)
  const { data: alerts } = usePoll<any[]>('/alerts', 20)
  const [m, setM] = useState<Metric>('cpu')
  if (!inv) return <Skeleton />
  if (!inv.connections.length) return <><div className="head"><h1>Vue d'ensemble</h1></div><div className="panel"><Empty title="Aucun hyperviseur connecté">Ajoute un Proxmox, un ESXi, un vCenter ou un cluster Nutanix pour voir tes machines ici.</Empty><p style={{ textAlign: 'center', paddingBottom: 26 }}><a className="btn primary" href="#hyperviseurs"><Plus size={16} />Connecter un hyperviseur</a></p></div></>
  const gs = inv.guests.filter((g) => !g.template), on = gs.filter((g) => g.status === 'running')
  const sum = (l: Guest[], f: (g: Guest) => number) => l.reduce((s, g) => s + f(g), 0)
  const firing = alerts?.filter((a) => !a.resolved) ?? [], down = inv.connections.filter((c) => c.ok === false)
  const cpuKnown = on.filter((g) => g.cpu != null), memKnown = on.filter((g) => value(g, 'mem') != null)
  const cpu = cpuKnown.length ? sum(cpuKnown, (g) => g.cpu! * g.cpus) / sum(cpuKnown, (g) => g.cpus) : null
  const memUsed = sum(memKnown, (g) => g.mem_used!), mem = memKnown.length ? pct(memUsed, sum(memKnown, (g) => g.mem_total)) : null
  // Un stockage partagé est annoncé par chaque nœud : il ne compte qu'une fois.
  const stores = [...new Map(inv.storages.filter((s) => s.total).map((s) => [`${s.connection_id}|${s.shared ? s.name : s.ref}`, s])).values()]
  const used = stores.reduce((a, s) => a + s.used, 0), total = stores.reduce((a, s) => a + s.total, 0)
  const top = [...cpuKnown].sort((a, b) => b.cpu! - a.cpu!).slice(0, 5)
  const peak = Math.max(10, ...gs.flatMap((g) => trends?.guests[key(g)]?.[m].map((v) => v ?? 0) ?? []))
  const unknown = on.length - memKnown.length
  return (
    <>
      <div className="head">
        <div><h1>Vue d'ensemble</h1><p>{down.length ? `${down.length} hyperviseur${down.length > 1 ? 's' : ''} injoignable${down.length > 1 ? 's' : ''}.` : 'Tous les hyperviseurs répondent.'} {firing.length ? <a href="#alertes">{firing.length} alerte{firing.length > 1 ? 's' : ''} en cours</a> : 'Aucune alerte en cours.'}</p></div>
        <div className="row"><button className="btn" onClick={() => run('Inventaire actualisé', '/refresh')}><RefreshCw size={16} />Actualiser</button><a className="btn primary" href="#machines/nouvelle"><Plus size={16} />Créer une machine</a></div>
      </div>
      {down.map((c) => <p key={c.id} className="notice bad">{c.name} : {hide(c.error)} {c.ts && `Dernier état connu ${ago(c.ts)}.`}</p>)}
      <section className="panel pulse">
        <div className="rings">
          <Ring value={pct(on.length, gs.length)} label="Machines en marche" main={`${on.length} sur ${gs.length}`} detail={`${inv.nodes.length} nœud${inv.nodes.length > 1 ? 's' : ''}, ${inv.connections.length} connexion${inv.connections.length > 1 ? 's' : ''}`} />
          <Ring level value={cpu} label="Processeur" main={cpu == null ? 'Inconnu' : `${num(cpu, 1)} %`} detail={`de ${sum(on, (g) => g.cpus)} vCPU actifs`} />
          <Ring level value={mem} label="Mémoire" main={mem == null ? 'Inconnue' : `${num(mem)} %`} detail={mem == null ? `${bytes(sum(gs, (g) => g.mem_total))} attribués` : `${bytes(memUsed)}${unknown ? `, ${unknown} VM non mesurée${unknown > 1 ? 's' : ''}` : ' utilisés'}`} />
          <Ring level value={pct(used, total)} label="Stockage" main={total ? `${num(pct(used, total))} %` : 'Inconnu'} detail={`${bytes(total - used)} libres`} />
        </div>
        <div className="day"><Line area data={fleet(trends, gs, 'cpu')} k="cpu" label="Processeur du parc sur 24 h" color="var(--series)" /><Line area data={fleet(trends, gs, 'mem')} k="mem" label="Mémoire du parc sur 24 h" color="var(--series2)" /></div>
      </section>
      <section className="panel">
        <header><h2>Occupation des nœuds</h2>
          <div className="row"><div className="legend"><span>Surface : mémoire attribuée</span>{STEPS[m].map((s, i) => <span key={s}><i style={{ background: `var(--t${i})` }} />&lt; {s} %</span>)}<span><i style={{ background: 'var(--t4)' }} />plus</span></div>
            <div className="seg" role="group" aria-label="Couleur des tuiles"><button aria-pressed={m === 'cpu'} onClick={() => setM('cpu')}>Processeur</button><button aria-pressed={m === 'mem'} onClick={() => setM('mem')}>Mémoire</button></div></div></header>
        {inv.nodes.map((n) => {
          const c = inv.connections.find((c) => c.id === n.connection_id)!
          const mine = gs.filter((g) => g.connection_id === n.connection_id && g.node === n.name && g.mem_total).sort((a, b) => b.mem_total - a.mem_total)
          const H = mine.length > 6 ? 330 : mine.length > 3 ? 230 : 130
          return (
            <div className="host" key={n.connection_id + n.ref}>
              <div><h3>{n.name}</h3><Status s={n.status} /><span className="muted small">{c.name}, {c.info?.product ?? KINDS[c.kind]} {c.info?.version}</span>
                <span className="muted small">{n.cpu == null ? 'Charge du nœud non communiquée à ce compte' : `processeur ${num(n.cpu)} %, mémoire ${num(pct(n.mem_used, n.mem_total))} % de ${bytes(n.mem_total)}`}</span></div>
              {mine.length ? <div className="tiles" style={{ height: H }}>{treemap(mine.map((g) => ({ g, v: g.mem_total })), 0, 0, 1000, H).map(({ g, x, y, w, h }) => {
                const v = value(g, m), text = g.status !== 'running' ? 'Arrêtée' : v == null ? 'Charge inconnue' : `${num(v, 1)} %`
                return <button key={g.ref} className="tile" style={{ left: x / 10 + '%', top: (y / H) * 100 + '%', width: w / 10 + '%', height: (h / H) * 100 + '%' }} title={`${g.name}, ${bytes(g.mem_total)} de mémoire, ${m === 'cpu' ? 'processeur' : 'mémoire'} : ${text}`} aria-label={`${g.name}, ${text}`} onClick={() => open(g)}>
                  <span className={heat(g, m)}><b>{g.name}</b><em>{text}</em><em className="sub">{bytes(g.mem_total)}</em>{g.status === 'running' && <Spark values={trends?.guests[key(g)]?.[m]} max={peak} />}</span>
                </button>
              })}</div> : <p className="muted">Aucune machine visible sur ce nœud.</p>}
            </div>)
        })}
        {trends && <p className="foot muted small">Courbes : 24 dernières heures, toutes à la même échelle (0 à {num(peak)} %).</p>}
      </section>
      <div className="cols even">
        <section className="panel"><header><h2>Les plus actives</h2><a href="#machines">Toutes les machines</a></header>
          {top.length ? <ul className="list busy">{top.map((g) => <li key={key(g)}><Os os={traits?.[key(g)]?.os} type={g.type} /><div><button className="link" onClick={() => open(g)}>{g.name}</button><p>{g.node}</p></div><Spark values={trends?.guests[key(g)]?.cpu} /><b>{num(g.cpu, 1)} %</b></li>)}</ul> : <Empty title="Aucune mesure">La charge apparaît dès que l'hyperviseur la communique.</Empty>}
        </section>
        <section className="panel"><header><h2>Dernières opérations</h2></header>
          {ops?.length ? <ul className="list">{ops.map((o) => <li key={o.id}><div><b>{ACTIONS[o.action] ?? o.action}</b> {o.target}<p>{o.status === 'running' ? o.message : ago(o.started)}, par {o.username}</p></div><Status s={o.status === 'running' ? 'provisioning' : o.status} text={o.status === 'running' ? 'En cours' : undefined} /></li>)}</ul> : <Empty title="Rien pour le moment">Les créations, arrêts et snapshots apparaîtront ici.</Empty>}
        </section>
      </div>
      <section className="panel"><header><h2>Stockages</h2></header><div className="scroll"><table><thead><tr><th>Nom</th><th>Type</th><th>Occupation</th><th className="r">Libre</th></tr></thead><tbody>
        {stores.map((s) => <tr key={s.connection_id + s.ref}><td><b>{s.name}</b><small>{s.shared ? 'Partagé' : s.node}</small></td><td>{s.kind}</td><td><Bar value={pct(s.used, s.total)} /></td><td className="r">{bytes(s.total - s.used)}</td></tr>)}
      </tbody></table></div></section>
    </>
  )
}
