'use client'

import { Download, LoaderCircle, Settings, TriangleAlert, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useGame } from '@/components/game/game-provider'
import { fieldClass } from '@/components/kitchen/panel-parts'
import { Modal } from '@/components/ui/modal'
import { isAdminSession } from '@/lib/auth'
import { backupCollections, countCollections, type ResetScope, resetCollections } from '@/lib/db'
import { firebaseConfigured } from '@/lib/firebase'
import { emptyHampers } from '@/lib/hampers'

/** Qué se puede limpiar, con su explicación y si viene marcado. */
const OPTIONS: { scope: ResetScope; label: string; hint: string; checked: boolean }[] = [
  { scope: 'lots', label: 'Inventario', hint: 'Todas las compras y cantidades registradas (también los lotes borrados).', checked: true },
  { scope: 'movements', label: 'Historial', hint: 'El post-it Historial queda en blanco.', checked: true },
  { scope: 'hampers', label: 'Canastas de ropa', hint: 'Quedan vacías, como recién lavadas.', checked: true },
  { scope: 'petTracker', label: 'Comidas de Monchi y Mandy', hint: 'Los turnos marcados de días anteriores.', checked: true },
  { scope: 'products', label: 'Productos nuevos de la familia', hint: 'Los que crearon ustedes (no los del catálogo). Si los conservas, no hay que volver a crearlos.', checked: false },
  { scope: 'productSettings', label: 'Medidas de la casa', hint: 'Cuánto pesa su taza, cucharada y el frasco del azúcar.', checked: false },
]
const CONFIRM = 'EMPEZAR'

/** Engranaje en la tarjeta de quien entró: solo aparece para la administradora. */
export function AdminButton() {
  const { state } = useGame()
  const [open, setOpen] = useState(false)
  if (state.player?.access !== 'admin') return null
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Administración"
        title="Administración"
        className="grid size-8 place-items-center rounded-full text-hud-muted transition hover:bg-white/10 hover:text-hud-foreground"
      >
        <Settings aria-hidden className="size-4" />
      </button>
      {open && <AdminPanel onClose={() => setOpen(false)} />}
    </>
  )
}

type Step = { kind: 'idle' } | { kind: 'working'; text: string } | { kind: 'done'; file: string | null } | { kind: 'error'; text: string }

function AdminPanel({ onClose }: { onClose: () => void }) {
  const { state, dispatch } = useGame()
  const [chosen, setChosen] = useState<ResetScope[]>(OPTIONS.filter((option) => option.checked).map((option) => option.scope))
  const [counts, setCounts] = useState<Record<string, number> | null>(null)
  const [confirm, setConfirm] = useState('')
  const [step, setStep] = useState<Step>({ kind: 'idle' })
  const by = state.player?.name ?? 'Administradora'

  useEffect(() => {
    if (!firebaseConfigured) {
      setCounts({ lots: state.lots.length, movements: state.history.length, products: state.products.length, productSettings: Object.keys(state.settings).length, hampers: state.hampers.length, petTracker: Object.keys(state.feeding).length })
      return
    }
    countCollections(OPTIONS.map((option) => option.scope))
      .then(setCounts)
      .catch(() => setCounts({}))
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (scope: ResetScope) => setChosen((list) => (list.includes(scope) ? list.filter((entry) => entry !== scope) : [...list, scope]))

  const run = async () => {
    try {
      setStep({ kind: 'working', text: 'Comprobando que eres la administradora…' })
      if (!(await isAdminSession())) {
        setStep({ kind: 'error', text: 'Para borrar hay que entrar con la llave de Amy (cuenta de Google de la administradora). Sal y vuelve a entrar por la maceta.' })
        return
      }
      let file: string | null = null
      if (firebaseConfigured) {
        setStep({ kind: 'working', text: 'Descargando el respaldo…' })
        const backup = await backupCollections(chosen)
        file = `casa-peralta-respaldo-${state.today}.json`
        download(file, JSON.stringify({ household: 'Casa Peralta', exportedAt: new Date().toISOString(), exportedBy: by, collections: backup }, null, 2))
        setStep({ kind: 'working', text: 'Borrando…' })
        await resetCollections(chosen, emptyHampers(state.today, by), by, (text) => setStep({ kind: 'working', text: `Borrando ${text}` }))
      }
      dispatch({ type: 'resetLocal', scopes: chosen })
      setStep({ kind: 'done', file })
    } catch (error) {
      const code = (error as { code?: string }).code
      setStep({
        kind: 'error',
        text: code === 'permission-denied' ? 'Firestore no permitió borrar: revisa que las reglas nuevas de FIRESTORE.md estén publicadas.' : 'Algo falló a medio camino. No se perdió nada que no esté en el respaldo; puedes volver a intentarlo.',
      })
    }
  }

  return (
    <Modal label="Administración" onClose={step.kind === 'working' ? () => {} : onClose} maxWidth="max-w-[30rem]">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[0.6rem] font-medium uppercase tracking-[0.22em] text-hud-muted">Administración</p>
          <h2 className="font-serif text-2xl leading-tight">Empezar de cero</h2>
        </div>
        {step.kind !== 'working' && (
          <button type="button" onClick={onClose} aria-label="Cerrar" className="grid size-8 place-items-center rounded-full text-hud-muted transition hover:bg-white/10 hover:text-hud-foreground">
            <X className="size-4" />
          </button>
        )}
      </div>

      {step.kind === 'done' ? (
        <div className="mt-4 flex flex-col gap-3 text-sm">
          <p>Listo: la casa quedó limpia para registrar el inventario nuevo.</p>
          {step.file && (
            <p className="flex items-center gap-2 text-xs text-hud-muted">
              <Download className="size-3.5" />
              Se descargó el respaldo «{step.file}». Guárdalo por si necesitas consultar algo antiguo.
            </p>
          )}
          <p className="text-xs text-hud-muted">Siguiente paso: toca el post-it «Voz» del mural y dicta lo que hay en casa.</p>
          <button type="button" onClick={onClose} className="rounded-lg bg-amber-200/25 px-3 py-2 text-xs font-medium ring-1 ring-amber-200/50 transition hover:bg-amber-200/35">
            Cerrar
          </button>
        </div>
      ) : (
        <div className="mt-3 flex flex-col gap-3">
          <p className="text-xs leading-snug text-hud-muted">Borra los registros antiguos para empezar con el inventario real de hoy. Antes de borrar se descarga un respaldo con todo lo elegido.</p>
          <ul className="flex flex-col gap-1.5">
            {OPTIONS.map((option) => (
              <li key={option.scope}>
                <label className="flex cursor-pointer items-start gap-2 rounded-lg bg-white/6 p-2 text-xs transition hover:bg-white/10">
                  <input type="checkbox" checked={chosen.includes(option.scope)} onChange={() => toggle(option.scope)} disabled={step.kind === 'working'} className="mt-0.5 accent-amber-300" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="font-medium">{option.label}</span>
                      {counts && counts[option.scope] !== undefined && <span className="shrink-0 tabular-nums text-hud-muted">{counts[option.scope]} {counts[option.scope] === 1 ? 'registro' : 'registros'}</span>}
                    </span>
                    <span className="mt-0.5 block text-[0.68rem] leading-snug text-hud-muted">{option.hint}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>

          <div className="flex items-start gap-2 rounded-lg bg-hud-danger/10 p-2 text-[0.7rem] leading-snug ring-1 ring-hud-danger/40">
            <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-hud-danger" />
            <span>
              Esto borra para toda la familia y no se puede deshacer desde la app (solo queda el respaldo). Escribe <strong>{CONFIRM}</strong> para confirmar.
            </span>
          </div>
          <input value={confirm} onChange={(event) => setConfirm(event.target.value)} placeholder={CONFIRM} aria-label={`Escribe ${CONFIRM} para confirmar`} disabled={step.kind === 'working'} className={fieldClass} />

          {step.kind === 'error' && <p className="text-xs text-rose-200">{step.text}</p>}
          <button
            type="button"
            onClick={run}
            disabled={step.kind === 'working' || chosen.length === 0 || confirm.trim().toUpperCase() !== CONFIRM}
            className="flex items-center justify-center gap-2 rounded-lg bg-hud-danger/25 px-3 py-2 text-xs font-medium ring-1 ring-hud-danger/60 transition hover:bg-hud-danger/35 disabled:opacity-40"
          >
            {step.kind === 'working' && <LoaderCircle aria-hidden className="size-3.5 animate-spin" />}
            {step.kind === 'working' ? step.text : `Descargar respaldo y borrar ${chosen.length} ${chosen.length === 1 ? 'cosa' : 'cosas'}`}
          </button>
        </div>
      )}
    </Modal>
  )
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
