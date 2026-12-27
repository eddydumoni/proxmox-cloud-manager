import { useEffect, useRef, useState } from 'react'

/** Remplace l'écran VNC dans la démo publique : quelques commandes simulées, aucune machine derrière. */
export default function DemoConsole({ name, onClose }: { name: string; onClose: () => void }) {
  const [out, setOut] = useState<string[]>([`Console simulée de ${name}. Tape « aide » pour voir les commandes.`, ''])
  const [cmd, setCmd] = useState('')
  const end = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null)
  useEffect(() => { input.current?.focus() }, [])
  useEffect(() => { end.current?.scrollIntoView() }, [out])
  const prompt = `root@${name}:~# `
  const ANSWERS: Record<string, string> = {
    aide: 'aide  hostname  uptime  free  df  ip  clear  exit', hostname: name, uptime: ' up 12 days,  3:41,  1 user,  load average: 0.18, 0.22, 0.19',
    free: '               total        used        free\nMem:            3,9G        2,2G        1,7G\nSwap:           512M          0B        512M',
    df: 'Filesystem      Size  Used Avail Use% Mounted on\n/dev/sda1        20G  8,8G   11G  44% /', ip: '1: lo: 127.0.0.1/8\n2: eth0: 192.0.2.23/24',
  }
  const enter = () => {
    const c = cmd.trim().split(' ')[0]; setCmd('')
    if (c === 'exit') return onClose()
    if (c === 'clear') return setOut([])
    setOut((o) => [...o, prompt + cmd, ...(c ? (ANSWERS[c] ?? `${c} : commande absente de la démo`).split('\n') : [])])
  }
  return <div className="console" role="dialog" aria-label={`Console de ${name}`}><header><b>{name}</b><span>Console simulée</span><button className="btn small" onClick={onClose}>Fermer</button></header>
    <div className="term" onClick={() => input.current?.focus()}><pre>{out.join('\n')}</pre><label><span>{prompt}</span><input ref={input} aria-label="Commande" autoComplete="off" spellCheck={false} value={cmd} onChange={(e) => setCmd(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') enter(); if (e.key === 'Escape') { e.stopPropagation(); onClose() } }} /></label><div ref={end} /></div></div>
}
