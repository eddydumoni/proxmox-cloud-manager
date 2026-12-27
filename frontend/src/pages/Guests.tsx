import { ArrowDown, ArrowUp, Camera, Copy, LayoutGrid, List, Lock, Monitor, MoveRight, Play, Plus, Power, RotateCw, SlidersHorizontal, Square, Trash2, X } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { api, bytes, Conn, date, DEMO, duration, Guest, key, KINDS, num, open, Options, pct, usePoll, User } from '../api'
import { Bar, Check, Empty, Field, Form, Line, Modal, Os, osName, Skeleton, Spark, Status, useApp } from '../ui'

const DemoConsole = import.meta.env.VITE_DEMO === '1' ? lazy(() => import('../demoConsole')) : null
const SORT = {
  name: ['Nom', (g: Guest) => g.name], status: ['État', (g: Guest) => g.status], node: ['Emplacement', (g: Guest) => g.node],
  cpu: ['Processeur, 24 h', (g: Guest) => g.cpu], mem: ['Mémoire', (g: Guest) => (g.mem_host_view ? null : pct(g.mem_used, g.mem_total))],
  disk: ['Disque', (g: Guest) => pct(g.disk_used, g.disk_total)], uptime: ['En marche depuis', (g: Guest) => (g.status === 'running' ? g.uptime : null)],
} as const
type SortKey = keyof typeof SORT
const saved = () => { try { return localStorage.getItem('pcm-view') === 'cards' } catch { return false } }

export function Guests({ path }: { path: string[] }) {
  const { inv, staff, user, trends, traits, run } = useApp()
  const [q, setQ] = useState('')
  const [f, setF] = useState({ conn: '', status: '' })
  const [cards, setCards] = useState(saved)
  const [sort, setSort] = useState<{ k: SortKey; up: boolean }>({ k: 'name', up: true })
  const view = (v: boolean) => { setCards(v); try { localStorage.setItem('pcm-view', v ? 'cards' : 'table') } catch { /* stockage indisponible */ } }
  const close = () => (location.hash = 'machines')
  if (!inv) return <Skeleton rows={2} />
  const conn = (id: number) => inv.connections.find((c) => c.id === id)!
  const list = inv.guests.filter((g) => (!f.conn || String(g.connection_id) === f.conn) && (!f.status || (f.status === 'portal' ? g.managed : g.status === f.status)) && `${g.name} ${g.node} ${g.ref} ${g.tags.join(' ')} ${g.managed?.owner ?? ''}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => {
      const x = SORT[sort.k][1](a), y = SORT[sort.k][1](b)
      if (x == null || y == null) return x === y ? a.name.localeCompare(b.name) : x == null ? 1 : -1 // valeurs inconnues à la fin
      return (typeof x === 'string' ? x.localeCompare(y as string) : x - (y as number)) * (sort.up ? 1 : -1) || a.name.localeCompare(b.name)
    })
  const quick = (g: Guest) => {
    const has = (x: string) => conn(g.connection_id).features.includes(x), stop = (f: () => void) => (e: React.MouseEvent) => { e.stopPropagation(); f() }
    return <span className="quick">
      {g.status !== 'running' && !g.template && <button className="icon" title={g.locked ? 'Machine protégée' : 'Démarrer'} disabled={g.locked} onClick={stop(() => run(`Démarrage de ${g.name}`, '/guests/power', { connection_id: g.connection_id, ref: g.ref, action: 'start' }))}><Play size={16} /></button>}
      {has('console') && g.status === 'running' && <button className="icon" title="Console" onClick={stop(() => open(g, 'console'))}><Monitor size={16} /></button>}
      {has('snapshots') && <button className="icon" title="Snapshot" onClick={stop(() => open(g, 'snapshot'))}><Camera size={16} /></button>}
    </span>
  }
  const memory = (g: Guest) => g.mem_host_view ? <span className="muted small" title="Sans agent de mémoire dans la VM, l'hyperviseur ne connaît pas l'usage interne">{bytes(g.mem_total)}, usage inconnu</span> : <Bar value={pct(g.mem_used, g.mem_total)} label={`${bytes(g.mem_used)} sur ${bytes(g.mem_total)}`} />
  const disk = (g: Guest) => g.disk_used == null ? <span className="small">{bytes(g.disk_total)}</span> : <Bar value={pct(g.disk_used, g.disk_total)} label={`${bytes(g.disk_used)} sur ${bytes(g.disk_total)}`} />
  const nature = (g: Guest) => `${g.type === 'ct' ? 'Conteneur' : g.template ? 'Modèle' : 'VM'}${g.managed ? `, à ${g.managed.owner ?? 'personne'}` : ''}`
  const cur = path.length > 1 ? inv.guests.find((g) => String(g.connection_id) === path[0] && g.ref === path[1]) : null
  return (
    <>
      <div className="head"><div><h1>{staff ? 'Machines' : 'Mes machines'}</h1><p>{staff ? 'Toutes les VM et tous les conteneurs, quel que soit leur hyperviseur.' : `Bonjour ${user.username}. Voici les machines qui te sont attribuées.`}</p></div>
        {staff ? <a className="btn primary" style={{ textDecoration: 'none' }} href="#machines/nouvelle"><Plus size={16} />Créer une machine</a> : <a className="btn primary" style={{ textDecoration: 'none' }} href="#catalogue"><Plus size={16} />Demander une machine</a>}</div>
      <section className="panel">
        <header className="filters"><div className="row"><input placeholder="Filtrer par nom, nœud, étiquette" aria-label="Filtrer" value={q} onChange={(e) => setQ(e.target.value)} />
          <select aria-label="État" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">Tous les états</option><option value="running">En marche</option><option value="stopped">Arrêtées</option><option value="portal">Créées par le portail</option></select>
          {inv.connections.length > 1 && <select aria-label="Hyperviseur" value={f.conn} onChange={(e) => setF({ ...f, conn: e.target.value })}><option value="">Tous les hyperviseurs</option>{inv.connections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}</div>
          <div className="row"><span className="muted">{list.length} machine{list.length > 1 ? 's' : ''}</span>
            {cards && <select aria-label="Trier par" value={sort.k} onChange={(e) => { const k = e.target.value as SortKey; setSort({ k, up: !['cpu', 'mem', 'disk', 'uptime'].includes(k) }) }}>{(Object.keys(SORT) as SortKey[]).map((k) => <option key={k} value={k}>Trier : {SORT[k][0].toLowerCase()}</option>)}</select>}
            <div className="seg" role="group" aria-label="Affichage"><button aria-pressed={!cards} title="Tableau" onClick={() => view(false)}><List size={17} /></button><button aria-pressed={cards} title="Cartes" onClick={() => view(true)}><LayoutGrid size={17} /></button></div></div></header>
        {list.length ? cards ? <div className="cards">{list.map((g) => (
          <article key={key(g)} className={'card' + (g.status === 'running' ? '' : ' off') + (g === cur ? ' on' : '')} onClick={() => open(g)}>
            <header><Os os={traits?.[key(g)]?.os} type={g.type} /><div><button className="link">{g.name}</button><small>{nature(g)}, {g.node}</small></div><Status s={g.status} /></header>
            <div className="load"><Spark values={trends?.guests[key(g)]?.cpu} /><span><b>{g.status !== 'running' || g.cpu == null ? '—' : `${num(g.cpu, 1)} %`}</b> de {g.cpus} vCPU</span></div>
            <dl><dt>Mémoire</dt><dd>{memory(g)}</dd><dt>Disque</dt><dd>{disk(g)}</dd></dl>
            <footer><small>{g.status === 'running' ? `En marche depuis ${duration(g.uptime)}` : 'Arrêtée'}</small>{quick(g)}</footer>
          </article>))}</div>
          : <div className="scroll"><table>
          <thead><tr>{(Object.keys(SORT) as SortKey[]).map((k) => <th key={k} aria-sort={sort.k === k ? (sort.up ? 'ascending' : 'descending') : undefined}><button className="sort" onClick={() => setSort({ k, up: sort.k === k ? !sort.up : !['cpu', 'mem', 'disk', 'uptime'].includes(k) })}>{SORT[k][0]}{sort.k === k && (sort.up ? <ArrowUp size={13} /> : <ArrowDown size={13} />)}</button></th>)}<th><span className="sr">Actions</span></th></tr></thead>
          <tbody>{list.map((g) => (
            <tr key={key(g)} className={'click' + (g === cur ? ' on' : '')} onClick={() => open(g)}>
              <td><div className="ident"><Os os={traits?.[key(g)]?.os} type={g.type} /><div><button className="link">{g.name}</button><small>{nature(g)}</small></div></div></td>
              <td><Status s={g.status} /></td><td>{g.node}<small>{conn(g.connection_id).name}</small></td>
              <td><span className="trend" title={`${g.cpus} vCPU`}><Spark values={trends?.guests[key(g)]?.cpu} /><em>{g.status !== 'running' || g.cpu == null ? '—' : `${num(g.cpu, 1)} %`}</em></span></td>
              <td>{memory(g)}</td><td>{disk(g)}</td>
              <td>{g.status === 'running' ? duration(g.uptime) : '—'}</td><td className="r">{quick(g)}</td>
            </tr>))}</tbody></table></div>
          : <Empty title={inv.guests.length ? 'Aucune machine ne correspond' : 'Aucune machine'}>{inv.guests.length ? 'Élargis le filtre.' : staff ? "Connecte un hyperviseur ou crée une première machine." : 'Choisis une offre dans le libre-service pour obtenir ta première machine.'}</Empty>}
      </section>
      {cur && <Drawer key={cur.connection_id + cur.ref} g={cur} c={conn(cur.connection_id)} then={path[2]} onClose={close} />}
      {path[0] === 'nouvelle' && staff && <Create onClose={close} />}
    </>
  )
}

function Drawer({ g, c, then, onClose }: { g: Guest; c: Conn; then?: string; onClose: () => void }) {
  const { run, hide, staff, inv, traits } = useApp()
  const t = { connection_id: g.connection_id, ref: g.ref }
  const qs = `connection_id=${g.connection_id}&ref=${encodeURIComponent(g.ref)}`
  const { data: d, error, reload } = usePoll<any>(`/guests/detail?${qs}`, 20)
  const [hours, setHours] = useState(24)
  const { data: h } = usePoll<any[]>(`/history?${qs}&hours=${hours}`, 30)
  const [tab, setTab] = useState('activité')
  const [dlg, setDlg] = useState('')
  const [vnc, setVnc] = useState<{ id: string; password: string } | null>(null)
  const { toast } = useApp()
  const on = g.status === 'running', has = (x: string) => c.features.includes(x)
  const screen = async () => { try { setVnc(await api('/guests/console', 'POST', t)) } catch (e: any) { toast('error', 'Console', e.message) } }
  // Ouverture directe depuis un raccourci de la liste ; l'adresse est nettoyée pour ne pas la relancer.
  useEffect(() => {
    if (!then) return
    history.replaceState(null, '', location.hash.replace(/\/[^/]*$/, ''))
    if (then === 'console' && on && has('console')) screen()
    if (then === 'snapshot' && has('snapshots')) setDlg('snap')
  }, [then])
  const power = (action: string, title: string) => run(`${title} de ${g.name}`, '/guests/power', { ...t, action })
  const act = async (...a: Parameters<typeof run>) => { if (await run(...a)) setTimeout(reload, 3500); setDlg('') }
  useEffect(() => { const f = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('dialog[open], .console')) onClose() }; addEventListener('keydown', f); return () => removeEventListener('keydown', f) }, [])
  const nodes = inv!.nodes.filter((n) => n.connection_id === c.id && n.name !== g.node && n.status === 'online')
  return (
    <aside className="drawer" aria-label={g.name}>
      <div className="top"><Os os={d?.os ?? traits?.[key(g)]?.os} type={g.type} /><div><h1>{g.name}</h1><p className="row" style={{ marginTop: 6 }}><Status s={g.status} /><span className="muted">{g.type === 'ct' ? 'Conteneur' : 'VM'} sur {g.node}, {KINDS[c.kind]}</span></p></div><button className="icon" aria-label="Fermer" onClick={onClose}><X size={20} /></button></div>
      {g.locked ? <p className="notice warn"><Lock size={16} />Machine protégée : le portail ne peut pas l'arrêter, la modifier ni la supprimer. Snapshot et console restent possibles.</p>
        : g.managed?.expires && <p className="notice">{g.managed.expires < Date.now() / 1000 ? 'Bail terminé' : 'Bail'} jusqu'au {date(g.managed.expires)}. À cette date, la machine est arrêtée mais conservée.</p>}
      <div className="row">
        {has('console') && <button className="btn primary" disabled={!on} onClick={screen}><Monitor size={16} />Console</button>}
        {!on && <button className="btn" disabled={g.locked} onClick={() => power('start', 'Démarrage')}><Play size={16} />Démarrer</button>}
        {on && <><button className="btn" disabled={g.locked} onClick={() => power('shutdown', 'Arrêt')}><Power size={16} />Arrêter</button><button className="btn" disabled={g.locked} onClick={() => power('reboot', 'Redémarrage')}><RotateCw size={16} />Redémarrer</button><button className="btn" disabled={g.locked} onClick={() => setDlg('stop')}><Square size={14} />Forcer l'arrêt</button></>}
        {has('snapshots') && <button className="btn" onClick={() => setDlg('snap')}><Camera size={16} />Snapshot</button>}
      </div>
      <div className="tabs" role="tablist">{['activité', 'configuration', `snapshots (${d?.snapshots?.length ?? '…'})`, 'gestion'].map((x) => { const k = x.split(' ')[0]; return <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{x[0].toUpperCase() + x.slice(1)}</button> })}</div>
      {error && <p className="notice bad">{hide(error)}</p>}
      {tab === 'activité' && <><div className="row between"><span className="muted">{g.cpus} vCPU, {bytes(g.mem_total)} de mémoire, {bytes(g.disk_total)} de disque</span>
        <select style={{ width: 'auto' }} aria-label="Période" value={hours} onChange={(e) => setHours(+e.target.value)}><option value={1}>Dernière heure</option><option value={24}>24 heures</option><option value={168}>7 jours</option></select></div>
        {h && <div><Line area data={h} k="cpu" label="Processeur" color="var(--series)" />{!g.mem_host_view && <Line area data={h} k="mem" label="Mémoire" color="var(--series2)" />}{g.disk_used != null && <Line area data={h} k="disk" label="Disque" color="var(--series3)" />}</div>}
        {g.mem_host_view && <p className="muted small">L'usage mémoire interne n'est pas connu : la VM ne transmet pas ses statistiques à l'hyperviseur.</p>}</>}
      {tab === 'configuration' && d && <dl className="dl">
        <dt>Référence</dt><dd>{g.ref}</dd>{d.os && <><dt>Système</dt><dd>{osName(d.os) || d.os}</dd></>}<dt>Adresses IP</dt><dd>{d.ips?.length ? d.ips.map((i: string) => hide(i)).join(', ') : 'Non communiquées'}</dd>
        {d.disks?.map((x: any) => [<dt key={x.name}>{x.name}</dt>, <dd key={x.name + 'v'}>{x.value}</dd>])}{d.networks?.map((x: any) => [<dt key={x.name}>{x.name}</dt>, <dd key={x.name + 'v'}>{hide(x.value)}</dd>])}
        {g.pool && <><dt>Pool</dt><dd>{g.pool}</dd></>}{d.description && <><dt>Description</dt><dd>{hide(d.description)}</dd></>}</dl>}
      {tab === 'snapshots' && d && (d.snapshots.length ? <ul className="list">{d.snapshots.map((s: any) => <li key={s.id}><div><b>{s.name}</b><p>{date(s.created)}{s.description && `, ${s.description}`}</p></div>
        <div className="row"><button className="btn small" disabled={g.locked} onClick={() => setDlg('back:' + s.id)}>Restaurer</button><button className="btn small" disabled={g.locked} onClick={() => setDlg('del:' + s.id)}>Supprimer</button></div></li>)}</ul>
        : <Empty title="Aucun snapshot">{d.snapshots_error ? hide(d.snapshots_error) : "Prends-en un avant une mise à jour : tu pourras revenir en arrière."}</Empty>)}
      {tab === 'gestion' && <div className="stack" style={{ gap: 10, justifyItems: 'start' }}>
        {has('resize') && <button className="btn" disabled={g.locked} onClick={() => setDlg('resize')}><SlidersHorizontal size={16} />Changer le processeur et la mémoire</button>}
        {staff && has('clone') && <button className="btn" onClick={() => setDlg('clone')}><Copy size={16} />Cloner</button>}
        {staff && has('migrate') && nodes.length > 0 && <button className="btn" disabled={g.locked} onClick={() => setDlg('move')}><MoveRight size={16} />Migrer vers un autre nœud</button>}
        {staff && g.managed && <button className="btn" onClick={() => setDlg('lease')}>Modifier le bail et le propriétaire</button>}
        <button className="btn danger" disabled={g.locked || on} onClick={() => setDlg('delete')}><Trash2 size={16} />Supprimer la machine</button>{on && !g.locked && <small>Arrête la machine pour pouvoir la supprimer.</small>}</div>}
      {dlg === 'stop' && <Modal title={`Forcer l'arrêt de ${g.name} ?`} onClose={() => setDlg('')}><p>Le système n'aura pas le temps d'enregistrer son travail, comme lors d'une coupure de courant.</p><Form danger label="Forcer l'arrêt" onSubmit={async () => { await power('stop', 'Arrêt forcé'); setDlg('') }} /></Modal>}
      {dlg === 'snap' && <SnapDialog onClose={() => setDlg('')} go={(name, description) => act(`Snapshot de ${g.name}`, '/guests/snapshot', { ...t, name, description })} />}
      {dlg.startsWith('back:') && <Modal title="Restaurer ce snapshot ?" onClose={() => setDlg('')}><p>{g.name} reviendra à l'état du snapshot. Tout ce qui a changé depuis sera perdu.</p><Form danger label="Restaurer" onSubmit={() => act(`Retour arrière de ${g.name}`, '/guests/snapshot/rollback', { ...t, snapshot: dlg.slice(5) })} /></Modal>}
      {dlg.startsWith('del:') && <Modal title="Supprimer ce snapshot ?" onClose={() => setDlg('')}><p>Il ne sera plus possible de revenir à cet état. La machine n'est pas modifiée.</p><Form danger label="Supprimer le snapshot" onSubmit={() => act('Suppression du snapshot', '/guests/snapshot/delete', { ...t, snapshot: dlg.slice(4) })} /></Modal>}
      {dlg === 'resize' && <ResizeDialog g={g} onClose={() => setDlg('')} go={(cpus, mem_mb) => act(`Ressources de ${g.name}`, '/guests/resize', { ...t, cpus, mem_mb })} />}
      {dlg === 'clone' && <NameDialog title={`Cloner ${g.name}`} label="Cloner" hint="Copie complète et indépendante, créée arrêtée." onClose={() => setDlg('')} go={(name) => act(`Clonage de ${g.name}`, '/guests/clone', { ...t, name })} />}
      {dlg === 'delete' && <NameDialog danger title={`Supprimer ${g.name} ?`} label="Supprimer définitivement" hint={`Disques et snapshots seront effacés. Saisis « ${g.name} » pour confirmer.`} expect={g.name} onClose={() => setDlg('')} go={async (confirm) => { if (await run(`Suppression de ${g.name}`, '/guests/delete', { ...t, confirm })) onClose() }} />}
      {dlg === 'move' && <MoveDialog nodes={nodes} onClose={() => setDlg('')} go={async (node) => { await act(`Migration de ${g.name}`, '/guests/migrate', { ...t, node }); onClose() }} />}
      {dlg === 'lease' && <LeaseDialog g={g} onClose={() => setDlg('')} go={(b) => act('Bail modifié', '/guests/lease', { ...t, ...b })} />}
      {vnc && <Console name={g.name} {...vnc} onClose={() => setVnc(null)} />}
    </aside>
  )
}

function SnapDialog({ onClose, go }: { onClose: () => void; go: (n: string, d: string) => Promise<void> }) {
  const [n, setN] = useState('avant-maj'), [d, setD] = useState('')
  return <Modal title="Prendre un snapshot" onClose={onClose}><Form label="Prendre le snapshot" onSubmit={() => go(n, d)}>
    <Field label="Nom" hint="Lettres, chiffres, tirets. Commence par une lettre."><input required pattern="[A-Za-z][A-Za-z0-9_\-]{1,39}" value={n} onChange={(e) => setN(e.target.value)} /></Field>
    <Field label="Description (facultatif)"><input value={d} maxLength={300} onChange={(e) => setD(e.target.value)} /></Field></Form></Modal>
}
function NameDialog({ title, label, hint, expect, danger, onClose, go }: { title: string; label: string; hint: string; expect?: string; danger?: boolean; onClose: () => void; go: (n: string) => Promise<unknown> }) {
  const [n, setN] = useState('')
  return <Modal title={title} onClose={onClose}><Form danger={danger} disabled={expect ? n !== expect : !n} label={label} onSubmit={() => go(n)}><Field label="Nom" hint={hint}><input autoFocus required value={n} onChange={(e) => setN(e.target.value)} /></Field></Form></Modal>
}
function ResizeDialog({ g, onClose, go }: { g: Guest; onClose: () => void; go: (c: number, m: number) => Promise<void> }) {
  const [c, setC] = useState(g.cpus), [m, setM] = useState(Math.round(g.mem_total / 2 ** 20))
  return <Modal title={`Ressources de ${g.name}`} onClose={onClose}><Form label="Appliquer" onSubmit={() => go(c, m)}><div className="grid2"><Field label="vCPU"><input type="number" min={1} max={128} value={c} onChange={(e) => setC(+e.target.value)} /></Field><Field label="Mémoire (Mo)"><input type="number" min={64} step={64} value={m} onChange={(e) => setM(+e.target.value)} /></Field></div>
    {g.type === 'vm' && g.status === 'running' && <p className="notice">Pour une VM en marche, le changement s'applique en général au prochain arrêt complet.</p>}</Form></Modal>
}
function MoveDialog({ nodes, onClose, go }: { nodes: { ref: string; name: string }[]; onClose: () => void; go: (n: string) => Promise<void> }) {
  const [n, setN] = useState(nodes[0].ref)
  return <Modal title="Migrer la machine" onClose={onClose}><Form label="Migrer" onSubmit={() => go(n)}><Field label="Destination"><select value={n} onChange={(e) => setN(e.target.value)}>{nodes.map((x) => <option key={x.ref} value={x.ref}>{x.name}</option>)}</select></Field></Form></Modal>
}
function LeaseDialog({ g, onClose, go }: { g: Guest; onClose: () => void; go: (b: object) => Promise<void> }) {
  const { admin } = useApp()
  const { data: users } = usePoll<User[]>(admin ? '/users' : null)
  const [days, setDays] = useState('30'), [owner, setOwner] = useState(String(g.managed!.owner_id ?? ''))
  return <Modal title="Bail et propriétaire" onClose={onClose}><Form label="Enregistrer" onSubmit={() => go({ days: days ? +days : null, owner_id: owner ? +owner : null })}><Field label="Durée à partir d'aujourd'hui (jours)" hint="Laisse vide pour une durée illimitée."><input type="number" min={1} max={3650} value={days} onChange={(e) => setDays(e.target.value)} /></Field>
    {users && <Field label="Propriétaire"><select value={owner} onChange={(e) => setOwner(e.target.value)}>{users.map((u) => <option key={u.id} value={u.id}>{u.username}</option>)}</select></Field>}</Form></Modal>
}

function Console({ id, password, name, onClose }: { id: string; password: string; name: string; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null), rfb = useRef<any>(null)
  const [st, setSt] = useState('Connexion…')
  useEffect(() => {
    let dead = false
    if (DEMO) return
    import('@novnc/novnc').then(({ default: RFB }) => {
      if (dead || !box.current) return
      const r = new RFB(box.current, `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/console/${id}`, { credentials: { password }, wsProtocols: ['binary'] })
      r.scaleViewport = true; r.background = '#0b0f0d'
      r.addEventListener('connect', () => { setSt('Connectée'); r.focus() })
      r.addEventListener('disconnect', (e: any) => setSt(e.detail.clean ? 'Session terminée' : 'Connexion perdue'))
      rfb.current = r
    })
    return () => { dead = true; try { rfb.current?.disconnect() } catch { /* déjà fermée */ } }
  }, [])
  if (DEMO && DemoConsole) return <Suspense><DemoConsole name={name} onClose={onClose} /></Suspense>
  return <div className="console" role="dialog" aria-label={`Console de ${name}`}><header><b>{name}</b><span>{st}</span><button className="btn small" onClick={() => rfb.current?.sendCtrlAltDel()}>Ctrl Alt Suppr</button><button className="btn small" onClick={onClose}>Fermer</button></header><div ref={box} /></div>
}

export const blank = { type: 'ct', node: '', name: '', image: '', storage: '', network: '', cpus: 1, mem_mb: 1024, disk_gb: 8, os: '', ip: 'dhcp', gateway: '', start: true }
export type SpecT = typeof blank
/** Faux tant que les choix de l'hyperviseur ne sont pas lus : une demande sans stockage serait refusée. */
export const chosen = (s: SpecT) => !!(s.type === 'clone' ? s.image : s.storage)

/** Choix techniques communs à la création directe et aux offres du catalogue. */
export function SpecFields({ cid, s, set }: { cid: number; s: SpecT; set: (s: SpecT) => void }) {
  const { inv, hide } = useApp()
  const c = inv!.connections.find((c) => c.id === cid)!
  const { data: o, error } = usePoll<Options>(`/connections/${cid}/options`)
  const [fixed, setFixed] = useState(!['dhcp', 'manual'].includes(s.ip))
  const up = (x: Partial<SpecT>) => set({ ...s, ...x })
  const n = o?.nodes.find((n) => n.id === s.node) ?? o?.nodes[0]
  const kind = s.type === 'ct' ? 'ct' : 'vm'
  const images = n?.images.filter((i) => i.for === kind) ?? [], stores = n?.storages.filter((x) => x.for.includes(kind)) ?? []
  useEffect(() => {
    if (!n) return
    if (s.type === 'clone') { up({ node: n.id, image: o!.templates.some((t) => t.id === s.image) ? s.image : o!.templates[0]?.id ?? '' }); return }
    up({ node: n.id, image: images.some((i) => i.id === s.image) ? s.image : s.type === 'ct' ? images.find((i) => i.name.startsWith('debian'))?.id ?? images[0]?.id ?? '' : '',
      storage: stores.some((x) => x.id === s.storage) ? s.storage : stores[0]?.id ?? '',
      network: n.networks.some((x) => x.id === s.network) ? s.network : (n.networks.find((x) => !x.external) ?? n.networks[0])?.id ?? '' })
  }, [o, s.type, n?.id])
  if (error) return <p className="notice bad">{hide(error)}</p>
  if (!o || !n) return <p className="muted">Lecture des modèles, stockages et réseaux disponibles…</p>
  const net = n.networks.find((x) => x.id === s.network)
  return <>
    <div className="choice">{c.features.includes('ct') && <button type="button" aria-pressed={s.type === 'ct'} onClick={() => up({ type: 'ct', image: '' })}>Conteneur<small>Linux léger, prêt en secondes</small></button>}
      <button type="button" aria-pressed={s.type === 'vm'} onClick={() => up({ type: 'vm', image: '' })}>VM vide<small>Installation depuis une ISO</small></button>
      {c.features.includes('clone') && o.templates.length > 0 && <button type="button" aria-pressed={s.type === 'clone'} onClick={() => up({ type: 'clone', image: '' })}>Depuis un modèle<small>Clone d'une VM préparée</small></button>}</div>
    <div className="grid2">
      {o.nodes.length > 1 && <Field label="Nœud"><select value={s.node} onChange={(e) => up({ node: e.target.value })}>{o.nodes.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>}
      <Field label={s.type === 'vm' ? 'Image ISO' : 'Modèle'}><select required={s.type !== 'vm'} value={s.image} onChange={(e) => up({ image: e.target.value })}>{s.type === 'vm' && <option value="">Aucune</option>}{(s.type === 'clone' ? o.templates : images).map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></Field>
      {s.type !== 'clone' && <><Field label="Stockage"><select required value={s.storage} onChange={(e) => up({ storage: e.target.value })}>{stores.map((x) => <option key={x.id} value={x.id}>{x.name ?? x.id}, {bytes(x.free)} libres</option>)}</select></Field>
        <Field label="Réseau" hint={net?.external ? "Relié à une carte physique : visible du réseau de l'entreprise ou de l'école." : undefined}><select required value={s.network} onChange={(e) => up({ network: e.target.value })}>{n.networks.map((x) => <option key={x.id} value={x.id}>{x.name}{x.external ? ' (réseau physique)' : ''}</option>)}</select></Field></>}
    </div>
    <div className="grid3"><Field label="vCPU"><input type="number" min={1} max={128} required value={s.cpus} onChange={(e) => up({ cpus: +e.target.value })} /></Field><Field label="Mémoire (Mo)"><input type="number" min={64} step={64} required value={s.mem_mb} onChange={(e) => up({ mem_mb: +e.target.value })} /></Field><Field label="Disque (Go)"><input type="number" min={1} required value={s.disk_gb} onChange={(e) => up({ disk_gb: +e.target.value })} /></Field></div>
    {s.type === 'ct' && <div className="grid2"><Field label="Adresse IP"><select value={fixed ? 'fixed' : s.ip} onChange={(e) => { const v = e.target.value; setFixed(v === 'fixed'); up({ ip: v === 'fixed' ? '' : v, gateway: '' }) }}><option value="dhcp">Automatique (DHCP)</option><option value="fixed">Fixe</option><option value="manual">Aucune</option></select></Field>
      {fixed && <Field label="Adresse et masque"><input required placeholder="192.0.2.50/24" pattern="\d{1,3}(\.\d{1,3}){3}/\d{1,2}" value={s.ip} onChange={(e) => up({ ip: e.target.value })} /></Field>}{fixed && <Field label="Passerelle"><input placeholder="192.0.2.1" value={s.gateway} onChange={(e) => up({ gateway: e.target.value })} /></Field>}</div>}
  </>
}
export function AccessFields({ v, set }: { v: { password: string; ssh_key: string }; set: (v: any) => void }) {
  return <><Field label="Mot de passe root" hint="8 caractères au minimum, ou laisse vide et donne une clé SSH."><input type="password" autoComplete="new-password" minLength={8} value={v.password} onChange={(e) => set({ ...v, password: e.target.value })} /></Field>
    <Field label="Clé publique SSH (recommandé)"><textarea placeholder="ssh-ed25519 AAAA…" value={v.ssh_key} onChange={(e) => set({ ...v, ssh_key: e.target.value })} /></Field></>
}

function Create({ onClose }: { onClose: () => void }) {
  const { inv, run } = useApp()
  const conns = inv!.connections.filter((c) => c.ok)
  const [cid, setCid] = useState(conns[0]?.id)
  const [s, setS] = useState<SpecT>({ ...blank, type: conns[0]?.features.includes('ct') ? 'ct' : 'vm' })
  const [a, setA] = useState({ password: '', ssh_key: '' })
  const [days, setDays] = useState('')
  if (!conns.length) return <Modal title="Créer une machine" onClose={onClose}><Empty title="Aucun hyperviseur joignable">Connecte d'abord un hyperviseur.</Empty></Modal>
  return (
    <Modal wide title="Créer une machine" onClose={onClose}>
      <Form label="Créer la machine" disabled={!chosen(s)} onSubmit={async () => {
        if (await run(`Création de ${s.name}`, '/guests', { ...s, ...a, connection_id: cid, days: days ? +days : null })) onClose()
      }}>
        {conns.length > 1 && <Field label="Hyperviseur"><select value={cid} onChange={(e) => { const id = +e.target.value; if (id === cid) return; setCid(id); setS({ ...blank, name: s.name, type: conns.find((c) => c.id === id)!.features.includes('ct') ? 'ct' : 'vm' }) }}>{conns.map((c) => <option key={c.id} value={c.id}>{c.name} ({KINDS[c.kind]})</option>)}</select></Field>}
        <Field label="Nom" hint="Lettres, chiffres et tirets"><input autoFocus required pattern="[A-Za-z0-9]([A-Za-z0-9\-]{0,61}[A-Za-z0-9])?" value={s.name} onChange={(e) => setS({ ...s, name: e.target.value })} /></Field>
        <SpecFields key={cid} cid={cid} s={s} set={setS} />
        {s.type === 'ct' && <AccessFields v={a} set={setA} />}
        <div className="grid2"><Field label="Bail (jours)" hint="Vide : sans limite"><input type="number" min={1} max={3650} value={days} onChange={(e) => setDays(e.target.value)} /></Field><div style={{ paddingTop: 30 }}><Check label="Démarrer après la création" value={s.start} onChange={(start) => setS({ ...s, start })} /></div></div>
      </Form>
    </Modal>
  )
}
