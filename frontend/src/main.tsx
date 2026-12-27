import '@fontsource-variable/schibsted-grotesk'
import { Activity, Bell, Boxes, Eye, EyeOff, Gauge, HardDriveDownload, LayoutGrid, LogOut, Moon, Network, Palette as PaletteIcon, Search, Server, Settings, ShoppingBag, Sun } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { api, DEMO, Inventory, Traits, Trends, usePoll, User } from './api'
import { Alerts } from './pages/Alerts'
import { Admin } from './pages/Admin'
import { Backups } from './pages/Backups'
import { Catalog } from './pages/Catalog'
import { Connections } from './pages/Connections'
import { Guests } from './pages/Guests'
import { Insights } from './pages/Insights'
import { Overview } from './pages/Overview'
import { Topology } from './pages/Topology'
import './style.css'
import { App, Field, Form, Modal, Spark, useToasts } from './ui'

const PAGES = [
  { id: 'accueil', label: "Vue d'ensemble", icon: LayoutGrid, el: Overview, staff: true },
  { id: 'topologie', label: 'Topologie', icon: Network, el: Topology, staff: true },
  { id: 'machines', label: 'Machines', icon: Boxes, el: Guests },
  { id: 'catalogue', label: 'Libre-service', icon: ShoppingBag, el: Catalog },
  { id: 'protection', label: 'Protection', icon: HardDriveDownload, el: Backups, staff: true },
  { id: 'optimisation', label: 'Optimisation', icon: Gauge, el: Insights, staff: true },
  { id: 'alertes', label: 'Alertes', icon: Bell, el: Alerts, staff: true },
  { id: 'hyperviseurs', label: 'Hyperviseurs', icon: Server, el: Connections, staff: true },
  { id: 'administration', label: 'Administration', icon: Settings, el: Admin, admin: true },
]
const store = {
  get: (k: string) => { try { return localStorage.getItem(k) } catch { return null } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* stockage indisponible */ } },
}

const ACCENTS = { foret: 'Forêt', ocean: 'Océan', prune: 'Prune', ardoise: 'Ardoise' }
type Accent = keyof typeof ACCENTS
const theme = {
  dark: () => (store.get('pcm-theme') ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark',
  accent: (): Accent => { const a = store.get('pcm-accent'); return a && a in ACCENTS ? (a as Accent) : 'foret' },
}
document.documentElement.dataset.theme = theme.dark() ? 'dark' : 'light'
document.documentElement.dataset.accent = theme.accent()
const LOGO = import.meta.env.BASE_URL + 'favicon.svg'
// Décor de l'écran de connexion : une carte d'occupation imaginaire.
const ART = [34, 21, 13, 21, 8, 13, 5, 8, 13].map((n, i) => ({ n, tone: i % 4, load: Array.from({ length: 40 }, (_, x) => 34 + 22 * Math.sin(x / (5 + (i % 3)) + i * 1.7) + 7 * Math.sin(x / 1.6 + i)) }))

function Login({ ready, onDone }: { ready: boolean; onDone: () => void }) {
  const [f, set] = useState(DEMO ? { username: 'demo', password: 'demo' } : { username: '', password: '' })
  return (
    <main className="login">
      <div className="login-art" aria-hidden="true">{ART.map((a, i) => <i key={i} style={{ flexGrow: a.n, flexBasis: a.n * 6 }} className={'t' + a.tone}><Spark values={a.load} max={100} /></i>)}</div>
      <section>
        <img src={LOGO} alt="" width="46" />
        <h1>Proxmox Cloud Manager</h1>
        <p>{ready ? 'Proxmox, VMware et Nutanix dans un seul portail.' : 'Premier démarrage : crée le compte administrateur.'}</p>
        <Form label={ready ? 'Se connecter' : 'Créer le compte'} onSubmit={async () => { await api(ready ? '/login' : '/setup', 'POST', f); onDone() }}>
          <Field label="Identifiant"><input autoFocus required autoComplete="username" value={f.username} onChange={(e) => set({ ...f, username: e.target.value })} /></Field>
          <Field label="Mot de passe" hint={ready ? undefined : '12 caractères au minimum'}>
            <input type="password" required minLength={ready ? 1 : 12} autoComplete={ready ? 'current-password' : 'new-password'} value={f.password} onChange={(e) => set({ ...f, password: e.target.value })} />
          </Field>
        </Form>
        {DEMO && <p className="notice">Démo publique : le compte est déjà rempli, il suffit de valider.</p>}
      </section>
    </main>
  )
}

function Palette({ inv, pages, onClose }: { inv: Inventory | null; pages: typeof PAGES; onClose: () => void }) {
  const [q, setQ] = useState('')
  const [i, setI] = useState(0)
  const n = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  const hits = [
    ...pages.map((p) => ({ k: p.id, t: p.label, d: 'Page', h: '#' + p.id })),
    ...(inv?.guests ?? []).map((g) => ({ k: g.connection_id + g.ref, t: g.name, d: `${g.type === 'ct' ? 'Conteneur' : 'VM'} · ${g.node}`, h: `#machines/${g.connection_id}/${encodeURIComponent(g.ref)}` })),
  ].filter((x) => n(x.t).includes(n(q))).slice(0, 9)
  const go = (h: string) => { location.hash = h; onClose() }
  return (
    <Modal title="Aller à" onClose={onClose}>
      <input autoFocus placeholder="Machine ou page" aria-label="Rechercher" value={q} onChange={(e) => { setQ(e.target.value); setI(0) }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setI(Math.min(i + 1, hits.length - 1)) }
          if (e.key === 'ArrowUp') { e.preventDefault(); setI(Math.max(i - 1, 0)) }
          if (e.key === 'Enter' && hits[i]) go(hits[i].h)
        }} />
      <div className="hits">{hits.map((h, j) => <button key={h.k} className={j === i ? 'on' : ''} onClick={() => go(h.h)}><b>{h.t}</b><span>{h.d}</span></button>)}
        {!hits.length && <p className="muted">Aucun résultat.</p>}</div>
    </Modal>
  )
}

function Shell({ user, onLogout }: { user: User; onLogout: () => void }) {
  const staff = user.role !== 'user', admin = user.role === 'admin'
  const pages = PAGES.filter((p) => (admin || !p.admin) && (staff || !p.staff))
  const { data: inv, error, reload } = usePoll<Inventory>('/inventory', 15)
  const { data: alerts } = usePoll<{ resolved: number | null }[]>(staff ? '/alerts' : null, 30)
  const { data: reqs } = usePoll<{ status: string }[]>(staff ? '/requests' : null, 8)
  const { data: trends } = usePoll<Trends>('/trends', 60)
  const { data: traits, reload: readTraits } = usePoll<Traits>(staff ? '/traits' : null, 300)
  // Une machine créée ou retirée change la carte : inutile d'attendre la prochaine lecture.
  const fleet = inv?.guests.map((g) => g.connection_id + g.ref).join()
  useEffect(() => { if (fleet) readTraits() }, [fleet])
  const [hash, setHash] = useState(location.hash.slice(1))
  const [masked, setMasked] = useState(store.get('pcm-mask') === '1')
  const [dark, setDark] = useState(theme.dark)
  const [accent, setAccent] = useState<Accent>(theme.accent)
  const [look, setLook] = useState(false)
  const [find, setFind] = useState(false)
  const [pw, setPw] = useState(false)
  const { view, push, follow } = useToasts()
  useEffect(() => { const f = () => setHash(location.hash.slice(1)); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f) }, [])
  useEffect(() => { document.documentElement.dataset.theme = dark ? 'dark' : 'light'; store.set('pcm-theme', dark ? 'dark' : 'light') }, [dark])
  useEffect(() => { document.documentElement.dataset.accent = accent; store.set('pcm-accent', accent) }, [accent])
  useEffect(() => store.set('pcm-mask', masked ? '1' : '0'), [masked])
  useEffect(() => { const f = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key === 'k') { e.preventDefault(); setFind(true) } }; addEventListener('keydown', f); return () => removeEventListener('keydown', f) }, [])
  const hide = useCallback((v: string) => !masked ? v : v.replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, '•••.•••.•••.•••').replace(/[^\s@]+@[^\s!]+/g, '•••@•••').replace(/([0-9A-F]{2}:){5,}[0-9A-F]{2}/gi, '••:••:••'), [masked])
  const run = useCallback(async (title: string, path: string, body?: unknown, method = 'POST') => {
    try {
      const r = await api(path, method, body)
      if (r?.operation) follow(title, r.operation, reload)
      else { push('ok', title); reload() }
      return true
    } catch (e: any) { push('error', title, e.message); return false }
  }, [reload])
  const ctx = useMemo(() => ({ user, inv, trends, traits, reload, staff, admin, masked, toast: push, run, hide }), [user, inv, trends, traits, reload, masked, run, hide])
  const [id, ...rest] = hash.split('/')
  const page = pages.find((p) => p.id === id) ?? pages[0]
  const open = alerts?.filter((a) => !a.resolved).length ?? 0, todo = reqs?.filter((r) => r.status === 'pending').length ?? 0
  return (
    <App.Provider value={ctx}>
      <div className="shell">
        <nav aria-label="Navigation principale">
          <a className="brand" href={'#' + pages[0].id}><img src={LOGO} alt="" width="28" />Cloud Manager</a>
          <button className="search" onClick={() => setFind(true)}><Search size={16} />Rechercher<kbd>Ctrl K</kbd></button>
          {pages.map((p) => (
            <a key={p.id} href={'#' + p.id} aria-current={p === page ? 'page' : undefined}><p.icon size={18} /><span>{p.label}</span>
              {p.id === 'alertes' && open > 0 && <em className="crit">{open}</em>}{p.id === 'catalogue' && todo > 0 && <em>{todo}</em>}</a>
          ))}
          <div className="nav-foot">
            <button onClick={() => setPw(true)} className="who"><b>{user.username}</b><span>{{ admin: 'Administrateur', operator: 'Opérateur', user: 'Utilisateur' }[user.role]}</span></button>
            <div>
              <button className="icon" title={masked ? 'Afficher les adresses' : 'Mode présentation : masquer les adresses'} aria-pressed={masked} onClick={() => setMasked(!masked)}>{masked ? <EyeOff size={17} /> : <Eye size={17} />}</button>
              <button className="icon" title="Changer de thème" onClick={() => setDark(!dark)}>{dark ? <Sun size={17} /> : <Moon size={17} />}</button>
              <button className="icon" title="Couleurs de l'interface" onClick={() => setLook(true)}><PaletteIcon size={17} /></button>
              <button className="icon" title="Se déconnecter" onClick={() => api('/logout', 'POST').finally(onLogout)}><LogOut size={17} /></button>
            </div>
          </div>
        </nav>
        <main>
          {DEMO && <DemoBar user={user} onSwitch={onLogout} />}
          {error && <p className="notice bad" role="alert"><Activity size={16} /> {error}</p>}
          <page.el key={page.id} path={rest.map(decodeURIComponent)} />
        </main>
      </div>
      {find && <Palette inv={inv} pages={pages} onClose={() => setFind(false)} />}
      {look && <Modal title="Couleurs de l'interface" onClose={() => setLook(false)}>
        <div className="choice accents">{(Object.keys(ACCENTS) as Accent[]).map((a) => <button key={a} data-accent={a} aria-pressed={accent === a} onClick={() => setAccent(a)}><i /><i /><i />{ACCENTS[a]}</button>)}</div>
        <div className="choice"><button aria-pressed={!dark} onClick={() => setDark(false)}>Thème clair</button><button aria-pressed={dark} onClick={() => setDark(true)}>Thème sombre</button></div>
        <p className="muted small">Ce choix est gardé dans ce navigateur.</p></Modal>}
      {pw && <PasswordModal onClose={() => setPw(false)} onDone={() => { setPw(false); push('ok', 'Mot de passe changé') }} />}
      {view}
    </App.Provider>
  )
}

function DemoBar({ user, onSwitch }: { user: User; onSwitch: () => void }) {
  const as = async (role: string) => { await api('/demo/role', 'POST', { role }); location.hash = ''; onSwitch() }
  return <div className="demo-bar"><p><b>Démo publique.</b> Données fictives, rien n'est enregistré. <a href="https://github.com/eddydumoni/proxmox-cloud-manager">Code source et installation</a></p>
    <div className="seg" role="group" aria-label="Point de vue"><button aria-pressed={user.role === 'admin'} onClick={() => as('admin')}>Administrateur</button><button aria-pressed={user.role === 'user'} onClick={() => as('user')}>Utilisateur</button></div></div>
}

function PasswordModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, set] = useState({ old: '', new: '' })
  return (
    <Modal title="Changer mon mot de passe" onClose={onClose}>
      <Form label="Changer le mot de passe" onSubmit={async () => { await api('/password', 'POST', f); onDone() }}>
        <Field label="Mot de passe actuel"><input type="password" autoComplete="current-password" required value={f.old} onChange={(e) => set({ ...f, old: e.target.value })} /></Field>
        <Field label="Nouveau mot de passe" hint="12 caractères au minimum. Les autres sessions seront fermées."><input type="password" autoComplete="new-password" required minLength={12} value={f.new} onChange={(e) => set({ ...f, new: e.target.value })} /></Field>
      </Form>
    </Modal>
  )
}

function Root() {
  const [st, set] = useState<{ ready: boolean; user: User | null } | null>(null)
  const [error, setError] = useState('')
  const load = () => api('/status').then(set).catch((e) => setError(e.message))
  useEffect(() => { load(); addEventListener('pcm-logout', load); return () => removeEventListener('pcm-logout', load) }, [])
  if (!st) return <p className="boot">{error || 'Chargement…'}</p>
  return st.user ? <Shell key={st.user.id} user={st.user} onLogout={load} /> : <Login key={String(st.ready)} ready={st.ready} onDone={load} />
}
createRoot(document.getElementById('root')!).render(<Root />)
