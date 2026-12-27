import { X } from 'lucide-react'
import { createContext, ReactNode, useContext, useEffect, useRef, useState } from 'react'
import { api, Inventory, Op, Traits, Trends, User } from './api'

type Toast = { id: number; tone: 'ok' | 'error' | 'run'; title: string; text?: string }
export type Ctx = {
  user: User; inv: Inventory | null; trends: Trends | null; traits: Traits | null; reload: () => void; staff: boolean; admin: boolean; masked: boolean
  toast: (tone: Toast['tone'], title: string, text?: string) => void
  /** Lance une action, suit l'opération jusqu'à la fin et prévient du résultat. */
  run: (title: string, path: string, body?: unknown, method?: string) => Promise<boolean>
  hide: (v: string) => string
}
export const App = createContext<Ctx>(null as any)
export const useApp = () => useContext(App)

export function useToasts() {
  const [list, set] = useState<Toast[]>([])
  const n = useRef(0)
  const drop = (id: number) => set((l) => l.filter((t) => t.id !== id))
  const push = (tone: Toast['tone'], title: string, text?: string) => {
    const id = ++n.current
    set((l) => [...l.slice(-4), { id, tone, title, text }])
    if (tone !== 'run') setTimeout(() => drop(id), tone === 'error' ? 9000 : 4000)
    return id
  }
  const change = (id: number, text: string) => set((l) => l.map((t) => (t.id === id ? { ...t, text } : t)))
  const view = (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={'toast ' + t.tone}>
          {t.tone === 'run' && <i className="spin" />}
          <div><b>{t.title}</b>{t.text && <p>{t.text}</p>}</div>
          <button className="icon" aria-label="Fermer" onClick={() => drop(t.id)}><X size={15} /></button>
        </div>
      ))}
    </div>
  )
  const follow = async (title: string, oid: number, reload: () => void) => {
    const id = push('run', title, 'En cours')
    for (;;) {
      await new Promise((r) => setTimeout(r, 1000))
      const op = await api<Op[]>('/operations').then((l) => l.find((o) => o.id === oid)).catch(() => null)
      if (op === undefined) break
      if (op?.status === 'running') change(id, op.message)
      else if (op) {
        drop(id)
        push(op.status === 'ok' ? 'ok' : 'error', title, op.status === 'ok' ? 'Terminé' : op.message)
        reload(); setTimeout(reload, 1500)
        return
      }
    }
    drop(id)
  }
  return { view, push, follow }
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  return (
    <dialog ref={ref} className={wide ? 'wide' : ''} onClose={onClose} onMouseDown={(e) => e.target === ref.current && onClose()}>
      <header><h2>{title}</h2><button className="icon" aria-label="Fermer" onClick={onClose}><X size={18} /></button></header>
      <div className="dialog-body">{children}</div>
    </dialog>
  )
}

export function Form({ onSubmit, label, children, danger, disabled }: { onSubmit: () => Promise<unknown>; label: string; children?: ReactNode; danger?: boolean; disabled?: boolean }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <form onSubmit={async (e) => {
      e.preventDefault(); setBusy(true); setError('')
      try { await onSubmit() } catch (x: any) { setError(x.message) } finally { setBusy(false) }
    }}>
      {children}
      {error && <p className="notice bad" role="alert">{error}</p>}
      <div className="actions"><button className={danger ? 'btn danger' : 'btn primary'} disabled={busy || disabled}>{busy ? 'Un instant…' : label}</button></div>
    </form>
  )
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>
}
export function Check({ label, hint, value, onChange }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void }) {
  return <label className="check"><input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} /><span>{label}{hint && <small>{hint}</small>}</span></label>
}

export function Bar({ value, label }: { value: number | null; label?: string }) {
  const v = value == null ? 0 : Math.min(100, value)
  return (
    <span className="bar" title={label}>
      <i><b style={{ width: v + '%' }} className={v >= 90 ? 'crit' : v >= 75 ? 'warn' : ''} /></i>
      <em>{value == null ? '—' : `${value < 10 ? value.toFixed(1).replace('.', ',') : Math.round(value)} %`}</em>
    </span>
  )
}

const STATUS: Record<string, [string, string]> = {
  running: ['ok', 'En marche'], stopped: ['off', 'Arrêtée'], suspended: ['warn', 'Suspendue'], online: ['ok', 'En ligne'], offline: ['crit', 'Hors ligne'],
  pending: ['warn', 'À valider'], provisioning: ['run', 'Création'], ready: ['ok', 'Prête'], rejected: ['off', 'Refusée'], failed: ['crit', 'Échec'],
  ok: ['ok', 'Réussie'], error: ['crit', 'Échec'],
}
export function Status({ s, text }: { s: string; text?: string }) {
  const [c, t] = STATUS[s] ?? ['off', s]
  return <span className={'status ' + c}><i />{text ?? t}</span>
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty"><b>{title}</b>{children && <p>{children}</p>}</div>
}

/** Courbe temporelle avec lecture au survol. Une série par graphique. */
export function Line({ data, k, label, color, area }: { data: { t: number; [k: string]: number | null }[]; k: string; label: string; color: string; area?: boolean }) {
  const [at, setAt] = useState<number | null>(null)
  const pts = data.filter((d) => d[k] != null) as { t: number; [k: string]: number }[]
  const W = 600, H = 130, L = 34, B = 18
  if (pts.length < 2) return <figure className="chart"><figcaption><b>{label}</b></figcaption><p className="muted small">Pas encore assez de mesures. La courbe apparaît après quelques minutes.</p></figure>
  const max = [5, 10, 25, 50, 100].find((m) => m >= Math.max(...pts.map((p) => p[k]))) ?? Math.ceil(Math.max(...pts.map((p) => p[k])) / 50) * 50
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t
  const x = (t: number) => L + ((t - t0) / (t1 - t0 || 1)) * (W - L - 6), y = (v: number) => 6 + (1 - v / max) * (H - B - 6)
  // Un trou dans les mesures reste visible : la courbe est coupée.
  const gaps = pts.slice(1).map((p, i) => p.t - pts[i].t).sort((a, b) => a - b)
  const step = gaps[Math.floor(gaps.length / 2)]
  const path = pts.map((p, i) => `${i && p.t - pts[i - 1].t < step * 4 ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p[k]).toFixed(1)}`).join('')
  const fill = path.split('M').slice(1).map((seg) => { const q = seg.split('L'); return `M${q[0].split(',')[0]},${y(0)}L${q.join('L')}L${q[q.length - 1].split(',')[0]},${y(0)}Z` }).join('')
  const cur = at == null ? pts[pts.length - 1] : pts[at]
  const hm = (t: number) => new Date(t * 1000).toLocaleString('fr-FR', t1 - t0 > 86400 ? { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit' })
  return (
    <figure className="chart">
      <figcaption><b>{label}</b><span>{cur[k].toFixed(1).replace('.', ',')} % <small>{hm(cur.t)}</small></span></figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label}, ${pts.length} mesures`} onMouseLeave={() => setAt(null)}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect(), t = t0 + (((e.clientX - r.left) / r.width) * W - L) / (W - L - 6) * (t1 - t0)
          setAt(pts.reduce((b, p, i) => (Math.abs(p.t - t) < Math.abs(pts[b].t - t) ? i : b), 0))
        }}>
        {[0, 0.5, 1].map((f) => <g key={f}><line x1={L} x2={W - 6} y1={y(max * f)} y2={y(max * f)} className="grid" /><text x={L - 6} y={y(max * f) + 3.5} textAnchor="end">{(max * f).toLocaleString('fr-FR')}</text></g>)}
        <text x={L} y={H - 3}>{hm(t0)}</text><text x={W - 6} y={H - 3} textAnchor="end">{hm(t1)}</text>
        {area && <path d={fill} fill={color} opacity=".14" />}
        <path d={path} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" />
        {at != null && <><line x1={x(cur.t)} x2={x(cur.t)} y1={6} y2={H - B} className="cursor" /><circle cx={x(cur.t)} cy={y(cur[k])} r="4" fill={color} className="dot" /></>}
      </svg>
    </figure>
  )
}

/** Petite courbe sans axe. « max » fixe une échelle commune à plusieurs courbes. */
export function Spark({ values, max, className = '' }: { values?: (number | null)[]; max?: number; className?: string }) {
  if (!values || values.filter((v) => v != null).length < 2) return <svg className={'spark ' + className} aria-hidden="true" />
  const top = max ?? Math.max(10, ...values.map((v) => v ?? 0)), n = values.length - 1
  let d = '', a = '', first = -1
  const close = (i: number) => { if (first >= 0) a += `L${(i / n) * 100},30L${(first / n) * 100},30Z`; first = -1 }
  values.forEach((v, i) => {
    if (v == null) return close(i - 1)
    const p = `${((i / n) * 100).toFixed(1)},${(28 - (Math.min(v, top) / top) * 26).toFixed(1)}`
    d += (first < 0 ? 'M' : 'L') + p; a += (first < 0 ? 'M' : 'L') + p
    if (first < 0) first = i
  })
  close(n)
  return <svg className={'spark ' + className} viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><path className="a" d={a} /><path className="l" d={d} /></svg>
}

/** Jauge circulaire. « level » colore selon le seuil : inutile pour un simple décompte. */
export function Ring({ value, label, main, detail, level }: { value: number | null; label: string; main: string; detail: string; level?: boolean }) {
  const v = Math.max(0, Math.min(100, value ?? 0)), c = 2 * Math.PI * 26
  return (
    <div className="ring"><svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="26" /><circle cx="32" cy="32" r="26" className={'v ' + (level && v >= 90 ? 'crit' : level && v >= 75 ? 'warn' : '')} strokeDasharray={`${(v / 100) * c} ${c}`} transform="rotate(-90 32 32)" opacity={v ? 1 : 0} /></svg>
      <div><span>{label}</span><b>{main}</b><small>{detail}</small></div></div>
  )
}

const OS: [RegExp, string, string][] = [[/debian/i, 'De', 'Debian'], [/ubuntu/i, 'Ub', 'Ubuntu'], [/alpine/i, 'Al', 'Alpine'], [/rocky/i, 'Ro', 'Rocky Linux'], [/alma/i, 'Am', 'AlmaLinux'], [/centos/i, 'Ce', 'CentOS'], [/red ?hat|rhel/i, 'Rh', 'Red Hat'], [/fedora/i, 'Fe', 'Fedora'], [/arch/i, 'Ar', 'Arch Linux'], [/suse/i, 'Su', 'SUSE'], [/bsd|opnsense|pfsense/i, 'Bs', 'BSD'], [/^w(in|xp|vista|2k|\d)|windows/i, 'Wi', 'Windows'], [/^l2|linux/i, 'Li', 'Linux']]
export const osName = (os = '') => OS.find(([r]) => r.test(os))?.[2] ?? ''
/** Pastille du système. Sans information de l'hyperviseur, elle indique seulement VM ou conteneur. */
export function Os({ os, type }: { os?: string; type: 'vm' | 'ct' }) {
  const o = OS.find(([r]) => r.test(os ?? ''))
  return <span className={'os ' + type} title={o ? o[2] : type === 'ct' ? 'Conteneur' : 'VM'} aria-hidden="true">{o ? o[1] : type === 'ct' ? 'Ct' : 'Vm'}</span>
}

export function Skeleton({ rows = 3 }: { rows?: number }) {
  return <div className="skels" role="status" aria-label="Chargement">{Array.from({ length: rows }, (_, i) => <i key={i} style={{ height: i ? 210 : 96 }} />)}</div>
}
