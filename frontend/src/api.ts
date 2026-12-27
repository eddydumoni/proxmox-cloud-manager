import { useCallback, useEffect, useRef, useState } from 'react'

export type Role = 'admin' | 'operator' | 'user'
export type User = { id: number; username: string; role: Role; active: boolean; quota_guests: number; quota_cpu: number; quota_mem_gb: number; quota_disk_gb: number; used?: { guests: number; cpu: number; mem_mb: number; disk_gb: number } }
export type Kind = 'proxmox' | 'vmware' | 'nutanix'
export type Conn = { id: number; name: string; kind: Kind; host: string; port: number; username: string; pool: string | null; protected: boolean; enabled: boolean; ok?: boolean; error: string; ts?: number; info?: { product: string; version: string; missing: string[] }; features: string[]; guests: number; fingerprint: string | null }
export type Managed = { owner: string | null; owner_id: number; expires: number | null }
export type Guest = { connection_id: number; ref: string; name: string; type: 'vm' | 'ct'; status: string; node: string; cpus: number; cpu: number | null; mem_total: number; mem_used: number | null; mem_host_view: boolean; disk_total: number; disk_used: number | null; uptime: number; tags: string[]; pool: string; template: boolean; ips: string[]; managed: Managed | null; locked: boolean }
export type Node = { connection_id: number; ref: string; name: string; status: string; cpus: number | null; cpu: number | null; mem_total: number | null; mem_used: number | null; version: string }
export type Store = { connection_id: number; ref: string; name: string; node: string; kind: string; total: number; used: number; shared: boolean; content: string }
export type Inventory = { connections: Conn[]; nodes: Node[]; guests: Guest[]; storages: Store[] }
export type Op = { id: number; connection_id: number; ref: string; target: string; action: string; status: 'running' | 'ok' | 'error'; message: string; username: string; started: number; ended: number | null }
export type Options = { nodes: { id: string; name: string; images: { id: string; name: string; for: string }[]; storages: { id: string; name?: string; free: number; for: string[] }[]; networks: { id: string; name: string; external: boolean }[] }[]; templates: { id: string; name: string; node: string }[]; pools: string[] }

export type Trends = { start: number; step: number; guests: Record<string, { cpu: (number | null)[]; mem: (number | null)[] }> }
export type Traits = Record<string, { os: string; networks: string[] }>
/** Démo publique : l'API est simulée dans le navigateur, aucun serveur n'est contacté. */
export const DEMO = import.meta.env.VITE_DEMO === '1'
export const key = (g: { connection_id: number; ref: string }) => `${g.connection_id}|${g.ref}`
export const open = (g: { connection_id: number; ref: string }, then = '') => { location.hash = `machines/${g.connection_id}/${encodeURIComponent(g.ref)}${then && '/' + then}` }

export class ApiError extends Error {
  constructor(public status: number, public detail: any) {
    super(typeof detail === 'string' ? detail : Array.isArray(detail)
      ? detail.map((d) => `${d.loc?.slice(1).join(' ') || 'champ'} : ${String(d.msg).replace('Value error, ', '')}`).join(' ; ')
      : detail?.message ?? `Erreur ${status}`)
  }
}

export async function api<T = any>(path: string, method = 'GET', body?: unknown): Promise<T> {
  if (import.meta.env.VITE_DEMO === '1') return (await import('./demo')).answer(path, method, body) as Promise<T>
  let r: Response
  try {
    r = await fetch('/api' + path, { method, headers: { 'X-PCM': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
  } catch {
    throw new ApiError(0, 'Le portail ne répond pas.')
  }
  const d = await r.json().catch(() => null)
  if (r.status === 401 && path !== '/login') window.dispatchEvent(new Event('pcm-logout'))
  if (!r.ok) throw new ApiError(r.status, d?.detail ?? `Erreur ${r.status}`)
  return d
}

/** Relit une adresse à intervalle régulier, en pause quand l'onglet est masqué. */
export function usePoll<T>(path: string | null, seconds = 0) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  const alive = useRef(0)
  const reload = useCallback(async () => {
    if (!path) return
    const n = ++alive.current
    try {
      const d = await api<T>(path)
      if (n === alive.current) { setData(d); setError('') }
    } catch (e: any) { if (n === alive.current) setError(e.message) }
  }, [path])
  useEffect(() => {
    setData(null)
    reload()
    const t = seconds ? setInterval(() => { if (!document.hidden) reload() }, seconds * 1000) : 0
    return () => { clearInterval(t); alive.current++ }
  }, [reload, seconds])
  return { data, error, reload }
}

const units = ['o', 'Ko', 'Mo', 'Go', 'To', 'Po']
export function bytes(n: number | null | undefined) {
  if (n == null) return '—'
  let i = 0
  while (n >= 1024 && i < 5) { n /= 1024; i++ }
  return `${n.toLocaleString('fr-FR', { maximumFractionDigits: n < 10 && i > 2 ? 1 : 0 })} ${units[i]}`
}
export const pct = (a: number | null, b: number | null) => (a != null && b ? (a / b) * 100 : null)
export const num = (v: number | null | undefined, d = 0) => (v == null ? '—' : v.toLocaleString('fr-FR', { maximumFractionDigits: d }))
export const date = (t: number | null | undefined) => (t ? new Date(t * 1000).toLocaleString('fr-FR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—')
export function ago(t: number) {
  const s = Date.now() / 1000 - t
  if (s < 60) return "à l'instant"
  if (s < 3600) return `il y a ${Math.floor(s / 60)} min`
  if (s < 86400) return `il y a ${Math.floor(s / 3600)} h`
  return `il y a ${Math.floor(s / 86400)} j`
}
export function duration(s: number) {
  if (!s) return '—'
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600)
  return d ? `${d} j ${h} h` : h ? `${h} h ${Math.floor((s % 3600) / 60)} min` : `${Math.floor(s / 60)} min`
}
export const KINDS: Record<Kind, string> = { proxmox: 'Proxmox VE', vmware: 'VMware vSphere', nutanix: 'Nutanix AHV' }
export const ACTIONS: Record<string, string> = { create: 'Création', clone: 'Clonage', start: 'Démarrage', stop: 'Arrêt forcé', shutdown: 'Arrêt', reboot: 'Redémarrage', resize: 'Ressources', delete: 'Suppression', migrate: 'Migration', backup: 'Sauvegarde', snapshot_create: 'Snapshot', snapshot_rollback: 'Retour arrière', snapshot_delete: 'Suppression de snapshot', snapshot_auto: 'Snapshot planifié', expire: 'Fin de bail' }
