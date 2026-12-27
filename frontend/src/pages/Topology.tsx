import { Network, Server, ServerCog } from 'lucide-react'
import { useMemo, useState } from 'react'
import { key, KINDS, num, open } from '../api'
import { Empty, Os, osName, Skeleton, useApp } from '../ui'

type Item = { id: string; col: 0 | 1 | 2 | 3; y: number; links: string[] }
// Position et largeur de chaque colonne, en pourcentage.
const COL = [[0, 19], [27, 17], [52, 21], [82, 18]] as const
const ROW = 46, TOP = 38

/** Écarte les éléments d'une colonne en restant au plus près de la hauteur souhaitée. */
function spread(items: { id: string; want: number }[], gap: number) {
  const s = [...items].sort((a, b) => a.want - b.want)
  const y = s.map((i) => i.want)
  for (let i = 1; i < y.length; i++) y[i] = Math.max(y[i], y[i - 1] + gap)
  const over = y.length ? y[y.length - 1] - s[s.length - 1].want : 0
  y.forEach((_, i) => { y[i] = Math.max(i * gap, y[i] - over / 2) })
  return new Map(s.map((i, n) => [i.id, y[n]]))
}

export function Topology() {
  const { inv, traits } = useApp()
  const [cid, setCid] = useState(''), [hover, setHover] = useState(''), [pin, setPin] = useState('')
  const map = useMemo(() => {
    if (!inv) return null
    const conns = inv.connections.filter((c) => !cid || String(c.id) === cid)
    const items = new Map<string, Item>(), edges: [string, string][] = []
    const machines = conns.flatMap((c) => inv.nodes.filter((n) => n.connection_id === c.id).flatMap((n) => inv.guests
      .filter((g) => g.connection_id === c.id && g.node === n.name && !g.template)
      .sort((a, b) => (traits?.[key(a)]?.networks[0] ?? '~').localeCompare(traits?.[key(b)]?.networks[0] ?? '~') || a.name.localeCompare(b.name)).map((g) => ({ g, n, c }))))
    const mid = (l: number[]) => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : 0)
    machines.forEach(({ g }, i) => items.set('g' + key(g), { id: 'g' + key(g), col: 2, y: i * ROW, links: [] }))
    const nodes = conns.flatMap((c) => inv.nodes.filter((n) => n.connection_id === c.id).map((n) => ({ n, id: `n${c.id}|${n.ref}` })))
    const nets = new Map<string, { name: string; ys: number[] }>()
    machines.forEach(({ g, n, c }, i) => {
      edges.push([`n${c.id}|${n.ref}`, 'g' + key(g)])
      traits?.[key(g)]?.networks.forEach((w) => { const id = `w${c.id}|${w}`; nets.set(id, { name: w, ys: [...(nets.get(id)?.ys ?? []), i * ROW] }); edges.push(['g' + key(g), id]) })
    })
    let last = 0
    const ny = spread(nodes.map(({ n, id }) => { const l = machines.flatMap((m, i) => (m.n === n ? [i * ROW] : [])); last = l.length ? mid(l) : last + 1; return { id, want: last } }), 66)
    nodes.forEach(({ n, id }) => { items.set(id, { id, col: 1, y: ny.get(id)!, links: [] }); edges.push(['c' + n.connection_id, id]) })
    const cy = spread(conns.map((c) => ({ id: 'c' + c.id, want: mid(nodes.filter(({ n }) => n.connection_id === c.id).map(({ id }) => ny.get(id)!)) })), 66)
    conns.forEach((c) => items.set('c' + c.id, { id: 'c' + c.id, col: 0, y: cy.get('c' + c.id)!, links: [] }))
    const wy = spread([...nets].map(([id, w]) => ({ id, want: mid(w.ys) })), 58)
    nets.forEach((_, id) => items.set(id, { id, col: 3, y: wy.get(id)!, links: [] }))
    edges.forEach(([a, b]) => { items.get(a)?.links.push(b); items.get(b)?.links.push(a) })
    return { conns, nodes, machines, nets, items, edges, height: Math.max(...[...items.values()].map((i) => i.y), 0) + 60 }
  }, [inv, traits, cid])
  if (!inv || !map) return <Skeleton rows={2} />
  // Un élément met en valeur tout son chemin : vers l'hyperviseur d'un côté, vers le réseau de l'autre.
  const focus = hover || pin, lit = new Set<string>()
  const start = map.items.get(focus)
  if (start) {
    const walk = (id: string, dir: number) => { lit.add(id); const it = map.items.get(id)!; it.links.forEach((l) => { const o = map.items.get(l)!; if (Math.sign(o.col - it.col) === dir) walk(l, dir) }) }
    walk(focus, 1); walk(focus, -1)
  }
  const cls = (id: string, k: string) => `topo ${k}${start ? (lit.has(id) ? ' lit' : ' dim') : ''}`
  const at = (id: string) => { const i = map.items.get(id)!; return { left: COL[i.col][0] + '%', width: COL[i.col][1] + '%', top: TOP + i.y } }
  const on = (id: string) => ({ onMouseEnter: () => setHover(id), onMouseLeave: () => setHover(''), onFocus: () => setHover(id), onBlur: () => setHover('') })
  const toggle = (id: string) => ({ ...on(id), 'aria-pressed': pin === id, onClick: () => setPin(pin === id ? '' : id) })
  return (
    <>
      <div className="head"><div><h1>Topologie</h1><p>Où tourne chaque machine et à quel réseau elle est reliée. Survole un élément pour suivre ses liens, clique pour les garder affichés.</p></div>
        {inv.connections.length > 1 && <select style={{ width: 'auto' }} aria-label="Hyperviseur" value={cid} onChange={(e) => { setCid(e.target.value); setPin('') }}><option value="">Tous les hyperviseurs</option>{inv.connections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}</div>
      <section className="panel">{map.machines.length ? <div className="scroll"><div className="map" style={{ height: TOP + map.height }}>
        {['Hyperviseur', 'Nœud', 'Machine', 'Réseau'].map((t, i) => <h3 key={t} style={{ left: COL[i][0] + '%' }}>{t}</h3>)}
        <svg viewBox={`0 0 100 ${TOP + map.height}`} preserveAspectRatio="none" aria-hidden="true">{map.edges.map(([a, b]) => {
          const p = map.items.get(a)!, q = map.items.get(b)!, x1 = COL[p.col][0] + COL[p.col][1], x2 = COL[q.col][0], y1 = TOP + p.y + 19, y2 = TOP + q.y + 19, m = (x1 + x2) / 2
          return <path key={a + b} className={start ? (lit.has(a) && lit.has(b) ? 'lit' : 'dim') : ''} d={`M${x1},${y1}C${m},${y1} ${m},${y2} ${x2},${y2}`} />
        })}</svg>
        {map.conns.map((c) => <button key={c.id} className={cls('c' + c.id, 'conn')} style={at('c' + c.id)} {...toggle('c' + c.id)}><ServerCog size={18} /><span><b>{c.name}</b><small className={c.ok === false ? 'bad' : ''}>{c.ok === false ? 'Injoignable' : KINDS[c.kind]}</small></span></button>)}
        {map.nodes.map(({ n, id }) => <button key={id} className={cls(id, 'node')} style={at(id)} {...toggle(id)}><Server size={17} /><span><b>{n.name}</b><small>{n.status !== 'online' ? 'Hors ligne' : n.cpu == null ? 'En ligne' : `processeur ${num(n.cpu)} %`}</small></span></button>)}
        {map.machines.map(({ g }) => { const id = 'g' + key(g), os = traits?.[key(g)]?.os; return <button key={id} className={cls(id, 'guest ' + g.status)} style={at(id)} {...on(id)} onClick={() => open(g)} title={`${g.name}, ${g.type === 'ct' ? 'conteneur' : 'VM'}${osName(os) && ' ' + osName(os)}, ${g.status === 'running' ? 'en marche' : 'arrêtée'}`}><Os os={os} type={g.type} /><b>{g.name}</b><i /></button> })}
        {[...map.nets].map(([id, w]) => <button key={id} className={cls(id, 'net')} style={at(id)} {...toggle(id)}><Network size={17} /><span><b>{w.name}</b><small>{w.ys.length} machine{w.ys.length > 1 ? 's' : ''}</small></span></button>)}
        {!map.nets.size && <p className="muted small nonet" style={{ left: COL[3][0] + '%', width: COL[3][1] + '%', top: TOP }}>{traits ? "L'hyperviseur ne communique pas les réseaux à ce compte." : 'Lecture des réseaux…'}</p>}
      </div></div> : <Empty title="Rien à afficher">Connecte un hyperviseur ou crée une première machine.</Empty>}</section>
    </>
  )
}
