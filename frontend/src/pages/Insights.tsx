import { useEffect, useState } from 'react'
import { api, bytes, duration, Guest, usePoll } from '../api'
import { Empty, Field, Form, useApp } from '../ui'

const KIND: Record<string, [string, string]> = { undersized: ['Mémoire trop juste', 'crit'], disk: ['Disque presque plein', 'crit'], oversized: ['Surdimensionnée', 'warn'], idle: ['Inactive', 'warn'], stopped: ['Arrêtée', ''] }
export function Insights() {
  const { inv, admin, toast } = useApp()
  const { data: d, reload } = usePoll<{ since: number | null; tips: any[]; price: { cpu: number; ram: number; disk: number } | null }>('/insights', 60)
  const [p, setP] = useState({ cpu: 0, ram: 0, disk: 0 })
  useEffect(() => { if (d?.price) setP(d.price) }, [d?.price && JSON.stringify(d.price)])
  if (!d || !inv) return <p className="boot">Analyse des mesures…</p>
  const tips = [...d.tips].sort((a, b) => Object.keys(KIND).indexOf(a.kind) - Object.keys(KIND).indexOf(b.kind))
  // Une machine peut être à la fois inactive et surdimensionnée : son gain ne compte qu'une fois.
  const best = new Map<string, number>()
  tips.forEach((t) => best.set(t.connection_id + t.ref, Math.max(best.get(t.connection_id + t.ref) ?? 0, t.gain_mem)))
  const gain = [...best.values()].reduce((a, b) => a + b, 0), age = d.since ? Date.now() / 1000 - d.since : 0
  const cost = (g: Guest) => g.cpus * p.cpu + (g.mem_total / 2 ** 30) * p.ram + (g.disk_total / 2 ** 30) * p.disk
  const eur = (n: number) => n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })
  const gs = inv.guests.filter((g) => !g.template).sort((a, b) => cost(b) - cost(a)), priced = p.cpu + p.ram + p.disk > 0
  return (
    <>
      <div className="head"><div><h1>Optimisation</h1><p>{age < 3600 ? "Les conseils arrivent après une heure de mesures. En dessous, il n'y a pas de quoi conclure." : `Fondé sur ${duration(Math.min(age, 7 * 86400))} de mesures. Plus la période est longue, plus les conseils sont fiables.`}</p></div></div>
      <div className="cols">
        <section className="panel"><header><h2>Conseils</h2>{gain > 0 && <span className="tag ok">Jusqu'à {bytes(gain)} de mémoire récupérables</span>}</header>
          {tips.length ? <ul className="list">{tips.map((t, i) => <li key={i}><div><b>{t.name}</b> <span className={'tag ' + KIND[t.kind][1]}>{KIND[t.kind][0]}</span><p>{t.text}</p></div><a className="btn small" style={{ textDecoration: 'none' }} href={`#machines/${t.connection_id}/${encodeURIComponent(t.ref)}`}>Voir</a></li>)}</ul> : <Empty title="Rien à signaler">Aucune machine inactive, surdimensionnée ou proche de la saturation.</Empty>}</section>
        <section className="panel"><header><h2>Coût estimé par mois</h2>{priced && <b>{eur(gs.reduce((s, g) => s + cost(g), 0))}</b>}</header>
          {admin && <div className="pad"><Form label="Enregistrer les tarifs" onSubmit={async () => { await api('/price', 'PUT', p); toast('ok', 'Tarifs enregistrés'); reload() }}><div className="grid3">{([['cpu', '€ / vCPU'], ['ram', '€ / Go RAM'], ['disk', '€ / Go disque']] as const).map(([k, l]) => <Field key={k} label={l}><input type="number" min={0} step="0.01" value={p[k]} onChange={(e) => setP({ ...p, [k]: +e.target.value })} /></Field>)}</div></Form></div>}
          {priced ? <table><tbody>{gs.map((g) => <tr key={g.connection_id + g.ref}><td>{g.name}<small>{g.managed?.owner ?? ''}</small></td><td className="r">{eur(cost(g))}</td></tr>)}</tbody></table> : <Empty title="Aucun tarif défini">Indique tes propres prix pour estimer ce que coûte chaque machine.</Empty>}</section>
      </div>
    </>
  )
}
