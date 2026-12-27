/**
 * Démo publique : cette API tient dans la mémoire du navigateur et imite celle du portail.
 * Tout est fictif (adresses réservées à la documentation, RFC 5737) et disparaît au rechargement.
 * Ce fichier n'est pas inclus dans la version installée.
 */
import { ApiError, Conn, Guest, Kind, Managed, Node, Op, Options, Role, Store, User } from './api'

const GB = 2 ** 30, DAY = 86400, now = () => Math.floor(Date.now() / 1000), T0 = now()
const fail = (status: number, message: string): never => { throw new ApiError(status, message) }

// ---------------------------------------------------------------- parc fictif
type Load = { cpu: number; mem: number | null; disk: number | null; seed: number; os: string; nets: string[]; ip: string; start: number }
type G = Omit<Guest, 'managed' | 'locked' | 'cpu' | 'mem_used' | 'disk_used' | 'uptime' | 'mem_host_view' | 'ips'> & { load: Load }
const FEATURES: Record<Kind, string[]> = { proxmox: ['backup', 'clone', 'console', 'ct', 'migrate', 'resize', 'snapshots'], vmware: ['clone', 'migrate', 'resize', 'snapshots'], nutanix: ['clone', 'resize', 'snapshots'] }
const conns: Conn[] = ([
  [1, 'Proxmox Siège', 'proxmox', '192.0.2.10', 8006, 'portail@pve!pcm', 'Proxmox VE', '9.2.21'],
  [2, 'vCenter Lyon', 'vmware', '198.51.100.10', 443, 'portail@vsphere.local', 'VMware vCenter Server', '8.0.3'],
  [3, 'Nutanix Secours', 'nutanix', '203.0.113.10', 9440, 'portail', 'Nutanix AHV', '6.10'],
] as const).map(([id, name, kind, host, port, username, product, version]) => ({ id, name, kind, host, port, username, pool: kind === 'proxmox' ? 'LAB' : null, protected: true, enabled: true, ok: true, error: '', info: { product, version, missing: [] }, features: FEATURES[kind], guests: 0, fingerprint: Array.from({ length: 32 }, (_, i) => ((i * 37 + id * 91) % 256).toString(16).padStart(2, '0').toUpperCase()).join(':') }))
const nodes: (Node & { seed: number; base: number })[] = ([[1, 'pve-01', 32, 128, 21, 58], [1, 'pve-02', 32, 128, 34, 71], [2, 'esx-01', 24, 96, 27, 62], [2, 'esx-02', 24, 96, 15, 44], [3, 'ahv-01', 48, 192, 18, 39]] as const)
  .map(([connection_id, name, cpus, gb, base, mem], i) => ({ connection_id, ref: name, name, status: 'online', cpus, cpu: null, mem_total: gb * GB, mem_used: gb * GB * mem / 100, version: '', seed: 40 + i, base }))
const storages: Store[] = ([[1, 'local-lvm', 'pve-01', 'lvmthin', 1800, 61], [1, 'local-lvm', 'pve-02', 'lvmthin', 1800, 48], [1, 'sauvegardes', '', 'pbs', 8000, 72], [2, 'datastore-ssd', '', 'VMFS', 3600, 79], [3, 'conteneur-principal', '', 'Nutanix', 10000, 36]] as const)
  .map(([connection_id, name, node, kind, gb, p]) => ({ connection_id, ref: node ? `${node}/${name}` : name, name, node, kind, total: gb * GB, used: gb * GB * p / 100, shared: !node, content: '' }))

let serial = 100
function machine(c: number, node: string, name: string, type: 'vm' | 'ct', os: string, cpus: number, gb: number, disk: number, cpu: number, mem: number | null, used: number | null, nets: string[], status = 'running'): G {
  const id = ++serial
  return { connection_id: c, ref: c === 1 ? `${node}/${type === 'ct' ? 'lxc' : 'qemu'}/${id}` : `vm-${id}`, name, type, status, node, cpus, mem_total: gb * GB, disk_total: disk * GB, tags: [], pool: c === 1 ? 'LAB' : '', template: false,
    load: { cpu, mem, disk: used, seed: id, os, nets, ip: `${['', '192.0.2', '198.51.100', '203.0.113'][c]}.${id - 80}`, start: T0 - (1 + (id * 7) % 60) * DAY - id * 137 } }
}
const guests: G[] = [
  machine(1, 'pve-01', 'pare-feu', 'vm', 'opnsense', 4, 8, 32, 14, 46, 21, ['WAN', 'LAN', 'DMZ']),
  machine(1, 'pve-01', 'ad-01', 'vm', 'win11', 4, 8, 80, 6, 63, 48, ['LAN']),
  machine(1, 'pve-01', 'web-01', 'ct', 'debian', 2, 4, 20, 37, 58, 44, ['DMZ']),
  machine(1, 'pve-01', 'web-02', 'ct', 'debian', 2, 4, 20, 31, 55, 43, ['DMZ']),
  machine(1, 'pve-01', 'dns-01', 'ct', 'alpine', 1, 1, 4, 1.1, 22, 18, ['LAN']),
  machine(1, 'pve-01', 'proxy', 'ct', 'debian', 2, 2, 8, 9, 41, 29, ['DMZ', 'LAN']),
  machine(1, 'pve-02', 'postgres-01', 'vm', 'debian', 8, 32, 400, 46, 82, 67, ['LAN']),
  machine(1, 'pve-02', 'supervision', 'ct', 'debian', 4, 8, 120, 22, 71, 76, ['LAN']),
  machine(1, 'pve-02', 'gitlab', 'vm', 'ubuntu', 6, 16, 200, 28, 77, 61, ['LAN']),
  machine(1, 'pve-02', 'runner-01', 'vm', 'ubuntu', 8, 16, 80, 68, 69, 52, ['LAN']),
  machine(1, 'pve-02', 'siem', 'vm', 'ubuntu', 8, 24, 500, 41, 93, 71, ['LAN']),
  machine(2, 'esx-01', 'erp-prod', 'vm', 'Microsoft Windows Server 2022', 8, 32, 500, 33, 74, 63, ['Production']),
  machine(2, 'esx-01', 'sql-prod', 'vm', 'Microsoft Windows Server 2022', 12, 48, 900, 52, 88, 81, ['Production']),
  machine(2, 'esx-01', 'fichiers', 'vm', 'Microsoft Windows Server 2019', 4, 12, 1500, 7, 51, 73, ['Bureautique']),
  machine(2, 'esx-02', 'erp-recette', 'vm', 'Microsoft Windows Server 2022', 4, 16, 300, 1.2, 28, 40, ['Recette']),
  machine(2, 'esx-02', 'impression', 'vm', 'Microsoft Windows Server 2019', 2, 4, 80, 1.4, 36, 51, ['Bureautique']),
  machine(2, 'esx-02', 'vieux-intranet', 'vm', 'CentOS 7', 2, 4, 120, 0, null, null, ['Bureautique'], 'stopped'),
  machine(3, 'ahv-01', 'k8s-master', 'vm', 'rocky', 4, 16, 100, 17, 54, 33, ['VLAN 30']),
  machine(3, 'ahv-01', 'k8s-worker-1', 'vm', 'rocky', 8, 32, 200, 43, 66, 47, ['VLAN 30']),
  machine(3, 'ahv-01', 'k8s-worker-2', 'vm', 'rocky', 8, 32, 200, 39, 61, 45, ['VLAN 30']),
  machine(3, 'ahv-01', 'objets-s3', 'vm', 'debian', 4, 8, 2000, 8, 48, 58, ['VLAN 40']),
  machine(1, 'pve-01', 'site-alice', 'ct', 'debian', 1, 1, 8, 5, 38, 24, ['DMZ']),
  machine(1, 'pve-02', 'bot-karim', 'ct', 'alpine', 1, 1, 4, 3, 31, 19, ['LAN']),
]
const byName = (n: string) => guests.find((g) => g.name === n)!
const id = (g: { connection_id: number; ref: string }) => `${g.connection_id}|${g.ref}`

// ---------------------------------------------------------------- mesures : une fonction du temps, donc toujours cohérentes
const hash = (n: number) => { const x = Math.sin(n * 127.1) * 43758.5453; return x - Math.floor(x) }
function wave(base: number, seed: number, t: number, swing: number) {
  const hour = ((t + 3600) % DAY) / 3600, office = Math.exp(-((hour - 10.5) ** 2) / 7) + 0.85 * Math.exp(-((hour - 15.5) ** 2) / 7)
  const slow = Math.sin(t / 5200 + seed) * 0.5 + Math.sin(t / 1900 + seed * 2.3) * 0.3
  return Math.max(0.2, Math.min(98, base * (1 + swing * (office - 0.45) + swing * 0.45 * slow + swing * 0.3 * (hash(seed + Math.floor(t / 300)) - 0.5))))
}
const cpuAt = (g: G, t: number) => wave(g.load.cpu, g.load.seed, t, 0.65)
const memAt = (g: G, t: number) => (g.load.mem == null ? null : wave(g.load.mem, g.load.seed + 9, t, 0.07))
const diskAt = (g: G, t: number) => (g.load.disk == null ? null : g.load.disk - ((T0 - t) / DAY) * 0.15)
function series(ref: G | (typeof nodes)[number], from: number, step: number, n: number) {
  return Array.from({ length: n }, (_, i) => {
    const t = from + i * step
    if (!('load' in ref)) return { t, cpu: wave(ref.base, ref.seed, t, 0.5), mem: (ref.mem_used! / ref.mem_total!) * 100, disk: null }
    return ref.status !== 'running' || t < ref.load.start || t > now() ? { t, cpu: null, mem: null, disk: null } : { t, cpu: cpuAt(ref, t), mem: memAt(ref, t), disk: diskAt(ref, t) }
  })
}

// ---------------------------------------------------------------- état du portail
const users: (User & { active: boolean })[] = ([[1, 'demo', 'admin'], [2, 'alice', 'user'], [3, 'karim', 'operator']] as const)
  .map(([i, username, role]) => ({ id: i, username, role, active: true, quota_guests: 3, quota_cpu: 8, quota_mem_gb: 16, quota_disk_gb: 100 }))
let me: User | null = users[0]
const managed = new Map<string, Managed>([
  [id(byName('site-alice')), { owner: 'alice', owner_id: 2, expires: T0 + 21 * DAY }], [id(byName('bot-karim')), { owner: 'karim', owner_id: 3, expires: T0 + 6 * DAY }],
  [id(byName('runner-01')), { owner: 'demo', owner_id: 1, expires: null }], [id(byName('erp-recette')), { owner: 'demo', owner_id: 1, expires: null }]])
type Snap = { id: string; name: string; created: number; description: string }
const snaps = new Map<string, Snap[]>([
  [id(byName('site-alice')), [{ id: 'avant-maj', name: 'avant-maj', created: T0 - 2 * DAY, description: 'Avant la mise à jour de Nginx' }]],
  [id(byName('web-01')), [1, 2, 3].map((d) => ({ id: `auto1-${d}`, name: `auto1-${d}`, created: T0 - d * DAY, description: 'Planifié : Chaque nuit' }))]])
let count = 1000
const ops: Op[] = [], audit: { id: number; ts: number; username: string; action: string; target: string; ip: string }[] = []
const log = (action: string, target = '', username = me?.username ?? 'demo', ts = now()) => audit.unshift({ id: ++count, ts, username, action, target, ip: '192.0.2.200' })
;([['snapshot_auto', 'web-01', 'système', 40000, 9], ['backup', 'postgres-01', 'système', 31000, 412], ['start', 'site-alice', 'alice', 9200, 3], ['snapshot_create', 'gitlab', 'karim', 5400, 6], ['resize', 'runner-01', 'demo', 1500, 1]] as const)
  .forEach(([action, target, username, before, took]) => { const g = byName(target); ops.unshift({ id: ++count, connection_id: g.connection_id, ref: g.ref, target, action, status: 'ok', message: 'Terminé', username, started: T0 - before, ended: T0 - before + took }); log(action, target, username, T0 - before) })

const blank = { node: '', name: '', network: '', os: '', ip: 'dhcp', gateway: '', start: true }
let offers: any[] = [
  { name: 'Petit serveur Debian', description: 'Pour un service web, un bot ou un essai.', connection_id: 1, approval: false, max_days: 30, spec: { ...blank, type: 'ct', node: 'pve-01', image: 'ISO:vztmpl/debian-13-standard_13.6-1_amd64.tar.zst', storage: 'local-lvm', network: 'DMZ', cpus: 1, mem_mb: 1024, disk_gb: 8 } },
  { name: 'Hôte Docker', description: 'Pour lancer des conteneurs avec Docker Compose.', connection_id: 1, approval: true, max_days: 90, spec: { ...blank, type: 'ct', node: 'pve-02', image: 'ISO:vztmpl/ubuntu-24.04-standard_24.04-2_amd64.tar.zst', storage: 'local-lvm', network: 'LAN', cpus: 2, mem_mb: 4096, disk_gb: 32 } },
  { name: 'Windows Server', description: 'Pour tester une application métier, à installer dans la console.', connection_id: 1, approval: true, max_days: 60, spec: { ...blank, type: 'vm', node: 'pve-02', image: 'ISO:iso/windows-server-2025.iso', storage: 'local-lvm', network: 'LAN', cpus: 4, mem_mb: 8192, disk_gb: 80 } },
].map((o, i) => ({ id: i + 1, enabled: true, ...o }))
let price = { cpu: 3, ram: 1.5, disk: 0.05 }
const requests: any[] = [
  { id: 2, user_id: 2, username: 'alice', offer_id: 2, offer: 'Hôte Docker', name: 'docker-alice', reason: "Projet de fin d'année", days: 60, status: 'pending', comment: '', created: T0 - 1900 },
  { id: 1, user_id: 2, username: 'alice', offer_id: 1, offer: 'Petit serveur Debian', name: 'site-alice', reason: '', days: 30, status: 'ready', comment: '', created: T0 - 9 * DAY }]
let policies: any[] = [{ id: 1, name: 'Chaque nuit', connection_id: 1, refs: [byName('web-01').ref, byName('web-02').ref, byName('postgres-01').ref], every_hours: 24, keep: 3, enabled: true, last_run: T0 - 40000 }]
let rules: any[] = ([['Hyperviseur injoignable', 'connection', 0, 2, 'critical'], ['Machine arrêtée', 'stopped', 0, 2, 'critical'], ['Processeur saturé', 'cpu', 90, 10, 'warning'], ['Mémoire presque pleine', 'mem', 92, 10, 'warning'], ['Disque presque plein', 'disk', 85, 10, 'warning'], ['Stockage presque plein', 'storage', 85, 10, 'critical']] as const)
  .map(([name, metric, threshold, minutes, severity], i) => ({ id: i + 1, name, metric, threshold, minutes, severity, enabled: true }))
const alerts = [{ id: 2, rule: 'Mémoire presque pleine', target: 'siem', severity: 'warning', message: 'siem : 93 % de la mémoire (seuil 92 %)', since: T0 - 2700, fired: T0 - 2100, resolved: null }, { id: 1, rule: 'Processeur saturé', target: 'runner-01', severity: 'warning', message: 'runner-01 : 96 % du processeur (seuil 90 %)', since: T0 - 90000, fired: T0 - 89400, resolved: T0 - 86000 }]
const saved = new Map<string, number>(guests.filter((g) => g.connection_id === 1).map((g, i) => [id(g), i === 4 ? T0 - 11 * DAY : T0 - 31000 - i * 240]))

// ---------------------------------------------------------------- règles communes, comme dans le vrai portail
const LEVEL: Record<Role, number> = { user: 0, operator: 1, admin: 2 }
const need = (role: Role) => { if (LEVEL[me!.role] < LEVEL[role]) fail(403, 'Droits insuffisants.') }
const conn = (i: number) => conns.find((c) => c.id === i) ?? fail(404, 'Connexion introuvable.')
const mine = (g: G) => managed.get(id(g))?.owner_id === me!.id
const visible = () => guests.filter((g) => me!.role !== 'user' || mine(g))
function target(b: { connection_id: number; ref: string }, safe = false): G {
  const g = visible().find((g) => g.connection_id === +b.connection_id && g.ref === b.ref) ?? fail(404, 'Machine introuvable.')
  if (!safe && conn(g.connection_id).protected && !managed.has(id(g))) fail(423, "Machine protégée : elle n'a pas été créée par le portail. Un administrateur peut lever la protection de la connexion.")
  return g
}
function publicGuest(g: G): Guest {
  const { load, ...x } = g, on = g.status === 'running', t = now(), m = managed.get(id(g)) ?? null, mem = on ? memAt(g, t) : null, disk = diskAt(g, t)
  return { ...x, cpu: on ? cpuAt(g, t) : null, mem_used: mem == null ? null : (mem / 100) * g.mem_total, mem_host_view: false, disk_used: disk == null ? null : (disk / 100) * g.disk_total, uptime: on ? t - load.start : 0, ips: [load.ip], managed: m, locked: conn(g.connection_id).protected && !m }
}
const usage = (uid: number) => guests.filter((g) => managed.get(id(g))?.owner_id === uid).reduce((u, g) => ({ guests: u.guests + 1, cpu: u.cpu + g.cpus, mem_mb: u.mem_mb + g.mem_total / 2 ** 20, disk_gb: u.disk_gb + g.disk_total / GB }), { guests: 0, cpu: 0, mem_mb: 0, disk_gb: 0 })
function quota(u: User, cpus: number, mem_mb: number, disk_gb: number) {
  if (u.role === 'admin') return
  const n = usage(u.id)
  for (const [label, used, max] of [['machines', n.guests + 1, u.quota_guests], ['vCPU', n.cpu + cpus, u.quota_cpu], ['Go de mémoire', (n.mem_mb + mem_mb) / 1024, u.quota_mem_gb], ['Go de disque', n.disk_gb + disk_gb, u.quota_disk_gb]] as const)
    if (used > max) fail(409, `Quota dépassé pour ${u.username} : ${used} ${label} demandés, ${max} autorisés.`)
}
/** Une opération dure quelques secondes, puis modifie le parc. */
function operate(g: { connection_id: number; ref: string; name: string }, action: string, label: string, apply: () => void, steps = ['Envoi à l’hyperviseur', 'Exécution'], username = me!.username) {
  if (g.ref && ops.some((o) => o.status === 'running' && o.connection_id === g.connection_id && o.ref === g.ref)) fail(409, 'Une opération est déjà en cours sur cette machine.')
  const op: Op = { id: ++count, connection_id: g.connection_id, ref: g.ref, target: g.name, action, status: 'running', message: steps[0], username, started: now(), ended: null }
  ops.unshift(op); log(label, g.name, username)
  steps.slice(1).forEach((s, i) => setTimeout(() => { op.message = s }, (i + 1) * 1100))
  setTimeout(() => { apply(); op.status = 'ok'; op.message = 'Terminé'; op.ended = now() }, steps.length * 1100)
  return { operation: op.id }
}
function provision(owner: User, cid: number, s: any, days: number | null, done = () => {}) {
  const node = nodes.find((n) => n.connection_id === cid && n.ref === s.node) ?? nodes.find((n) => n.connection_id === cid)!
  const model = s.type === 'clone' ? guests.find((g) => g.ref === s.image) : null
  return operate({ connection_id: cid, ref: '', name: s.name }, 'create', 'Création de machine', () => {
    const g = machine(cid, node.name, s.name, s.type === 'ct' ? 'ct' : 'vm', model?.load.os ?? s.image ?? '', s.cpus, s.mem_mb / 1024, s.disk_gb, 2.5, 24, 12, [s.network || (cid === 1 ? 'LAN' : cid === 2 ? 'Recette' : 'VLAN 30')], s.start ? 'running' : 'stopped')
    g.load.start = now(); guests.push(g); managed.set(id(g), { owner: owner.username, owner_id: owner.id, expires: days ? now() + days * DAY : null }); done()
  }, ['Réservation du numéro', 'Préparation du disque', 'Configuration du réseau', 'Démarrage'])
}
function options(cid: number): Options {
  const nets = [...new Set(guests.filter((g) => g.connection_id === cid).flatMap((g) => g.load.nets))]
  const iso = ['debian-13.4.0-amd64-netinst.iso', 'ubuntu-24.04-live-server-amd64.iso', 'windows-server-2025.iso'].map((n) => ({ id: `ISO:iso/${n}`, name: n, for: 'vm' }))
  const ct = ['debian-13-standard_13.6-1_amd64.tar.zst', 'ubuntu-24.04-standard_24.04-2_amd64.tar.zst', 'alpine-3.23-default_amd64.tar.xz'].map((n) => ({ id: `ISO:vztmpl/${n}`, name: n, for: 'ct' }))
  return { pools: cid === 1 ? ['LAB'] : [], templates: [], nodes: nodes.filter((n) => n.connection_id === cid).map((n) => ({ id: n.ref, name: n.name, images: cid === 1 ? [...ct, ...iso] : iso,
    storages: storages.filter((s) => s.connection_id === cid && s.kind !== 'pbs' && (!s.node || s.node === n.name)).map((s) => ({ id: s.name, free: s.total - s.used, for: ['vm', 'ct'] })), networks: nets.map((w) => ({ id: w, name: w, external: w === 'WAN' })) })) }
}
function tips() {
  const out: any[] = []
  for (const g of guests) {
    const base = { connection_id: g.connection_id, ref: g.ref, name: g.name, gain_mem: 0, gain_disk: 0 }, { cpu, mem, disk } = g.load
    if (g.status === 'stopped') { out.push({ ...base, kind: 'stopped', text: `Arrêtée, mais occupe ${Math.round(g.disk_total / GB)} Go de disque.` }); continue }
    if (now() - g.load.start < 3600) continue
    if (cpu < 2) out.push({ ...base, kind: 'idle', gain_mem: g.mem_total, text: `Presque inactive : ${cpu.toFixed(1).replace('.', ',')} % de processeur en moyenne. Vérifie son rôle avant de l'arrêter.` })
    if (mem != null && mem < 45 && g.mem_total > GB) { const want = Math.ceil((g.mem_total / 2 ** 20) * mem * 1.4 / 100 / 128) * 128; out.push({ ...base, kind: 'oversized', gain_mem: g.mem_total - want * 2 ** 20, text: `Mémoire surdimensionnée : ${mem} % utilisés au maximum. ${want} Mo suffiraient, avec 40 % de marge.` }) }
    if (mem != null && mem > 90) out.push({ ...base, kind: 'undersized', text: `Mémoire trop juste : pic à ${mem} %.` })
    if (disk != null && disk > 80) out.push({ ...base, kind: 'disk', text: `Disque rempli à ${disk} %.` })
  }
  return out
}
const list = (l: any[], set: (l: any[]) => void) => (m: string, i: number, b: any) => {
  if (m === 'GET') return l
  need('operator')
  if (m === 'POST') set([...l, { last_run: 0, ...b, id: ++count }])
  if (m === 'PUT') set(l.map((x) => (x.id === i ? { ...x, ...b, id: i } : x)))
  if (m === 'DELETE') set(l.filter((x) => x.id !== i))
  return {}
}
function snapshot(g: G, name: string, description: string) { const k = id(g); snaps.set(k, [...(snaps.get(k) ?? []), { id: name, name, created: now(), description }]) }

// ---------------------------------------------------------------- routes
export async function answer(path: string, method: string, body?: unknown): Promise<unknown> {
  await new Promise((r) => setTimeout(r, 60))
  // Copie : l'interface ne doit jamais tenir les objets internes, comme avec un vrai serveur.
  return structuredClone(route(path, method, structuredClone(body ?? {})))
}
function route(path: string, m: string, b: any): unknown {
  const url = new URL(path, 'http://demo'), q = Object.fromEntries(url.searchParams) as any, [, r, a, z] = url.pathname.split('/')
  if (r === 'status') return { ready: true, user: me }
  if (r === 'login') { me = users.find((u) => u.username === b.username && u.active) ?? fail(401, 'Dans la démo, utilise « demo », « alice » ou « karim ».'); return me }
  if (r === 'logout') { me = null; return {} }
  if (r === 'demo') { me = users.find((u) => u.role === b.role)!; return {} }
  if (!me) fail(401, 'Connexion requise.')
  const staff = me!.role !== 'user'
  switch (r) {
    case 'password': return fail(409, 'Indisponible dans la démo : les mots de passe ne sont pas gérés.')
    case 'inventory': return {
      connections: conns.filter((c) => c.enabled).map((c) => ({ ...c, ts: now(), guests: guests.filter((g) => g.connection_id === c.id).length })), guests: visible().filter((g) => conn(g.connection_id).enabled).map(publicGuest),
      nodes: staff ? nodes.filter((n) => conn(n.connection_id).enabled).map(({ seed, base, ...n }) => ({ ...n, cpu: wave(base, seed, now(), 0.5) })) : [], storages: staff ? storages.filter((s) => conn(s.connection_id).enabled) : [] }
    case 'refresh': return {}
    case 'trends': { const step = 1800, first = (Math.floor(now() / step) - 47) * step
      return { start: first, step, guests: Object.fromEntries(visible().map((g) => { const s = series(g, first, step, 48); return [id(g), { cpu: s.map((p) => p.cpu), mem: s.map((p) => p.mem) }] })) } }
    case 'traits': need('operator'); return Object.fromEntries(guests.map((g) => [id(g), { os: g.load.os, networks: g.load.nets }]))
    case 'history': { const g = target(q, true), h = +q.hours, step = Math.max(60, (h * 3600) / 180); return series(g, Math.floor((now() - h * 3600) / step) * step, step, 181).filter((p) => p.cpu != null) }
    case 'operations': return ops.filter((o) => staff || o.username === me!.username).slice(0, +(q.limit ?? 100))
    case 'audit': need('admin'); return audit
    case 'alerts': return alerts
    case 'channels': if (m === 'GET') return []; return fail(409, "La démo n'envoie aucun message. Installe le portail pour recevoir les alertes.")
    case 'insights': need('operator'); return { since: T0 - 7 * DAY, tips: tips(), price }
    case 'price': need('admin'); price = b; return {}
    case 'rules': return list(rules, (l) => { rules = l })(m, +a, b)
    case 'policies':
      if (z === 'run') { const p = policies.find((p) => p.id === +a); p.last_run = now()
        return { operations: p.refs.flatMap((ref: string) => { const g = guests.find((g) => g.connection_id === p.connection_id && g.ref === ref); return g ? [operate(g, 'snapshot_auto', 'Snapshot planifié', () => { snapshot(g, `auto${p.id}-${now()}`, `Planifié : ${p.name}`); const auto = snaps.get(id(g))!.filter((s) => s.name.startsWith(`auto${p.id}-`)), old = auto.slice(0, -p.keep); snaps.set(id(g), snaps.get(id(g))!.filter((s) => !old.includes(s))) }, undefined, 'système').operation] : [] }) } }
      return list(policies, (l) => { policies = l })(m, +a, b)
    case 'offers': if (m === 'GET') return offers.filter((o) => staff || o.enabled).map((o) => ({ ...o, cost: price.cpu + price.ram + price.disk ? o.spec.cpus * price.cpu + (o.spec.mem_mb / 1024) * price.ram + o.spec.disk_gb * price.disk : null })); need('admin'); return list(offers, (l) => { offers = l })(m, +a, b)
    case 'requests': {
      if (m === 'GET') return requests.filter((x) => staff || x.user_id === me!.id)
      const fulfil = (x: any) => { const o = offers.find((o) => o.id === x.offer_id) ?? fail(404, "Cette offre n'existe plus."), owner = users.find((u) => u.id === x.user_id)!; quota(owner, o.spec.cpus, o.spec.mem_mb, o.spec.disk_gb); x.status = 'provisioning'; provision(owner, o.connection_id, { ...o.spec, name: x.name }, x.days, () => { x.status = 'ready' }) }
      if (z === 'decision') { need('operator'); const x = requests.find((x) => x.id === +a); if (x?.status !== 'pending') fail(409, 'Cette demande a déjà été traitée.'); if (b.approve) fulfil(x); else { x.status = 'rejected'; x.comment = b.comment }; log(b.approve ? 'Demande acceptée' : 'Demande refusée', x.name); return {} }
      const o = offers.find((o) => o.id === b.offer_id)!
      if (o.spec.type === 'ct' && !b.password && !b.ssh_key) fail(422, 'Un conteneur demande un mot de passe root ou une clé ssh.')
      quota(me!, o.spec.cpus, o.spec.mem_mb, o.spec.disk_gb)
      const x = { id: ++count, user_id: me!.id, username: me!.username, offer_id: o.id, offer: o.name, name: b.name, reason: b.reason, days: b.days, status: 'pending', comment: '', created: now() }
      requests.unshift(x); log('Demande de machine', b.name); if (!o.approval) fulfil(x); return { id: x.id } }
    case 'users':
      need('admin')
      if (m === 'GET') return users.map((u) => ({ ...u, used: usage(u.id) }))
      if (m === 'POST') { if (users.some((u) => u.username.toLowerCase() === b.username.toLowerCase())) fail(409, 'Ce nom est déjà utilisé.'); const { password, ...u } = b; users.push({ ...u, id: ++count, active: true }); log('Création de compte', b.username); return {} }
      if (+a === me!.id && (m === 'DELETE' || b.active === false)) fail(409, 'Tu ne peux pas supprimer ton propre compte.')
      if (m === 'DELETE') users.splice(users.findIndex((u) => u.id === +a), 1); else { delete b.password; Object.assign(users.find((u) => u.id === +a)!, b) }
      return {}
    case 'connections':
      need('operator')
      if (z === 'options') return options(+a)
      if (m === 'GET') return conns.map((c) => ({ ...c, ts: now(), guests: guests.filter((g) => g.connection_id === c.id).length }))
      if (m === 'PUT' && !b.secret && b.host === conn(+a).host) { Object.assign(conn(+a), { name: b.name, protected: b.protected, enabled: b.enabled }); return {} }
      return fail(409, "La démo ne se connecte à aucun serveur : n'y saisis pas de vrai secret. Installe le portail pour relier ton hyperviseur.")
    case 'backups': need('operator'); return conns.filter((c) => c.enabled).map((c) => { const st = storages.filter((s) => s.connection_id === c.id && s.kind === 'pbs')
      return { connection_id: c.id, name: c.name, kind: c.kind, supported: c.kind === 'proxmox', items: [], error: '', storages: st.map((s) => ({ id: s.name, total: s.total, used: s.used })), guests: guests.filter((g) => g.connection_id === c.id).map((g) => ({ ref: g.ref, name: g.name, last: saved.get(id(g)) ?? null })) } })
    case 'guests': break
    default: return fail(404, 'Indisponible dans la démo.')
  }
  if (!a) { need('operator'); if (b.type === 'ct' && !b.password && !b.ssh_key) fail(422, 'Un conteneur demande un mot de passe root ou une clé SSH.'); return provision(me!, b.connection_id, b, b.days) }
  if (a === 'detail') { const g = target(q, true), l = g.load
    return { os: l.os, description: '', ips: g.status === 'running' ? [l.ip] : [], disks: [{ name: g.type === 'ct' ? 'rootfs' : 'scsi0', value: `${g.disk_total / GB} Go` }], networks: l.nets.map((w, i) => ({ name: `net${i}`, value: `${w}, BC:24:11:00:${String(i).padStart(2, '0')}:${(l.seed % 256).toString(16).padStart(2, '0').toUpperCase()}` })), snapshots: snaps.get(id(g)) ?? [] } }
  const safe = ['snapshot', 'backup', 'console', 'clone', 'lease'].includes(a) && !z, g = target(b, safe), k = id(g)
  switch (a) {
    case 'console': if (g.status !== 'running') fail(409, 'La machine est arrêtée.'); log('Ouverture de console', g.name); return { id: 'demo', password: '' }
    case 'power': {
      const m = managed.get(k)
      if (b.action === 'start' && m?.expires && m.expires < now()) fail(409, 'Le bail est terminé. Un opérateur doit le prolonger avant le démarrage.')
      return operate(g, b.action, { start: 'Démarrage', stop: 'Arrêt forcé', shutdown: 'Arrêt', reboot: 'Redémarrage' }[b.action as string]!, () => { g.status = ['start', 'reboot'].includes(b.action) ? 'running' : 'stopped'; if (g.status === 'running') { g.load.start = now(); g.load.cpu ||= 3 } }) }
    case 'resize': return operate(g, 'resize', 'Changement de ressources', () => { g.cpus = b.cpus; g.mem_total = b.mem_mb * 2 ** 20 })
    case 'delete': if (b.confirm !== g.name) fail(409, 'Le nom saisi ne correspond pas.'); if (g.status === 'running') fail(409, 'Arrête la machine avant de la supprimer.'); return operate(g, 'delete', 'Suppression de machine', () => { guests.splice(guests.indexOf(g), 1); managed.delete(k); snaps.delete(k) })
    case 'clone': need('operator'); return operate({ ...g, ref: '', name: b.name }, 'clone', 'Clonage de machine', () => { const c = machine(g.connection_id, g.node, b.name, g.type, g.load.os, g.cpus, g.mem_total / GB, g.disk_total / GB, 3, 30, g.load.disk, g.load.nets, 'stopped'); guests.push(c); managed.set(id(c), { owner: me!.username, owner_id: me!.id, expires: null }) }, ['Copie du disque', 'Copie du disque : 60 %', 'Configuration'])
    case 'migrate': need('operator'); return operate(g, 'migrate', `Migration vers ${b.node}`, () => { const own = managed.get(k), s = snaps.get(k); managed.delete(k); snaps.delete(k); g.node = b.node; if (g.connection_id === 1) g.ref = `${b.node}/${g.ref.split('/').slice(1).join('/')}`; if (own) managed.set(id(g), own); if (s) snaps.set(id(g), s) }, ['Vérification', 'Copie de la mémoire', 'Bascule'])
    case 'snapshot':
      if (!z) { if (snaps.get(k)?.some((s) => s.name === b.name)) fail(409, 'Un snapshot porte déjà ce nom.'); return operate(g, 'snapshot_create', `Snapshot ${b.name}`, () => snapshot(g, b.name, b.description)) }
      if (z === 'rollback') return operate(g, 'snapshot_rollback', `Retour au snapshot ${b.snapshot}`, () => {})
      return operate(g, 'snapshot_delete', `Suppression du snapshot ${b.snapshot}`, () => { snaps.set(k, (snaps.get(k) ?? []).filter((s) => s.id !== b.snapshot)) })
    case 'backup': return operate(g, 'backup', 'Sauvegarde', () => { saved.set(k, now()) }, ['Snapshot', 'Envoi : 40 %', 'Envoi : 85 %'])
    case 'lease': { need('operator'); const o = managed.get(k) ?? fail(404, 'Élément introuvable.'), u = users.find((u) => u.id === b.owner_id); managed.set(k, { ...o, ...(u ? { owner: u.username, owner_id: u.id } : {}), expires: b.days ? now() + b.days * DAY : null }); return {} }
  }
  return fail(404, 'Indisponible dans la démo.')
}
