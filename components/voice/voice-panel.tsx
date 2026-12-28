'use client'

import { AnimatePresence, motion } from 'framer-motion'
import { LoaderCircle, Mic, MicOff, Plus, Sparkles, Trash2, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useGame } from '@/components/game/game-provider'
import { fieldClass } from '@/components/kitchen/panel-parts'
import { boxClass, parseQty } from '@/components/kitchen/quantity'
import { Modal } from '@/components/ui/modal'
import { aiEnabled, interpretDictation } from '@/lib/ai'
import { articles, currentBrand, formatSoles, type ProductSettings, shelves, ZONE_CHOICES } from '@/lib/catalog'
import type { Lot } from '@/lib/lots'
import { productTypes } from '@/lib/product-types'
import { amountFor, articleOf, defaultExpiry, draftArticle, type Line, lineFrom, lineProblem, localToday, registrations, suggestedPrice, unitChoices, unitIdFor, validDate, type VoiceMode } from '@/lib/voice'
import { useSpeech } from './use-speech'

const NEW = '__nuevo__'
const EXAMPLE: Record<VoiceMode, string> = {
  compra: '«Compré 2 kilos de tomate, una plancha de huevos, 3 latas de atún y un costal de arroz de 25 kilos»',
  inventario: '«Hay medio costal de arroz, 12 huevos, 2 cajas de leche, 1 kilo de azúcar y 3 rollos de papel higiénico»',
}

/** Dictar al inventario: se habla (o se escribe), la IA propone filas, se revisan y se registran juntas. */
export function VoicePanel({ onClose }: { onClose: () => void }) {
  const { state, dispatch } = useGame()
  const [mode, setMode] = useState<VoiceMode>(state.lots.length === 0 ? 'inventario' : 'compra')
  const [text, setText] = useState('')
  const [lines, setLines] = useState<Line[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const speech = useSpeech((heard) => setText((current) => (current.trim() ? `${current.trim()}, ${heard}` : heard)))

  const interpret = async () => {
    speech.stop()
    setBusy(true)
    setNotice(null)
    const { items, notice: why } = await interpretDictation(text, mode, state.settings)
    setLines(items.map((item) => lineFrom(item, state.settings)))
    setNotice(why)
    setBusy(false)
  }

  const ready = (lines ?? []).filter((line) => lineProblem(line, state.lots, state.settings) === null)

  const save = () => {
    const done = registrations(ready, mode, state.lots, state.settings)
    for (const entry of done) {
      if (entry.kind === 'buy') dispatch(entry.action)
      else dispatch({ type: 'newProduct', article: entry.article, purchase: entry.purchase })
    }
    const created = done.filter((entry) => entry.kind === 'new').length
    dispatch({ type: 'toast', message: `Registré ${done.length} ${done.length === 1 ? 'producto' : 'productos'} por voz${created ? ` (${created} ${created === 1 ? 'nuevo' : 'nuevos'})` : ''}` })
    onClose()
  }

  return (
    <Modal label="Dictar al inventario" onClose={onClose} maxWidth="max-w-[40rem]">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[0.6rem] font-medium uppercase tracking-[0.22em] text-hud-muted">Post-it de voz</p>
          <h2 className="font-serif text-2xl leading-tight">Dictar al inventario</h2>
        </div>
        <button type="button" onClick={onClose} aria-label="Cerrar" className="grid size-8 place-items-center rounded-full text-hud-muted transition hover:bg-white/10 hover:text-hud-foreground">
          <X className="size-4" />
        </button>
      </div>

      <div className="mt-3 flex-1 overflow-y-auto pr-1">
        {lines === null ? (
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-white/6 p-1 text-xs">
              {(['compra', 'inventario'] as VoiceMode[]).map((option) => (
                <button key={option} type="button" aria-pressed={mode === option} onClick={() => setMode(option)} className={`rounded-lg px-2 py-1.5 transition ${mode === option ? 'bg-amber-200/25 ring-1 ring-amber-200/60' : 'text-hud-muted hover:bg-white/10'}`}>
                  {option === 'compra' ? 'Compré algo' : 'Esto hay en casa'}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                disabled={!speech.supported || busy}
                onClick={speech.listening ? speech.stop : speech.start}
                aria-label={speech.listening ? 'Dejar de escuchar' : 'Empezar a dictar'}
                className={`relative grid size-14 shrink-0 place-items-center rounded-full ring-1 transition disabled:opacity-40 ${speech.listening ? 'bg-hud-danger/30 ring-hud-danger/70' : 'bg-amber-200/25 ring-amber-200/60 hover:bg-amber-200/35'}`}
              >
                {speech.listening && <motion.span aria-hidden className="absolute inset-0 rounded-full ring-2 ring-hud-danger/60" animate={{ scale: [1, 1.35], opacity: [0.8, 0] }} transition={{ duration: 1.2, repeat: Infinity }} />}
                {speech.listening ? <MicOff className="size-6" /> : <Mic className="size-6" />}
              </button>
              <p className="text-xs leading-snug text-hud-muted">
                {!speech.supported
                  ? 'Este navegador no tiene dictado: escribe abajo o usa el micrófono del teclado del celular.'
                  : speech.listening
                    ? 'Te escucho… habla con pausas entre productos. Toca otra vez para terminar.'
                    : 'Toca el micrófono y di los productos con su cantidad. También puedes escribir o corregir el texto.'}
              </p>
            </div>
            {speech.error && <p className="text-xs text-rose-200">{speech.error}</p>}

            <div>
              <textarea
                value={text + (speech.interim ? `${text.trim() ? ', ' : ''}${speech.interim}` : '')}
                onChange={(event) => setText(event.target.value)}
                readOnly={speech.listening}
                rows={5}
                placeholder={EXAMPLE[mode]}
                aria-label="Lo dictado"
                className={`${fieldClass} resize-none text-sm leading-relaxed`}
              />
              <p className="mt-1 text-[0.66rem] text-hud-muted">Ejemplo: {EXAMPLE[mode]}</p>
            </div>

            <button
              type="button"
              onClick={interpret}
              disabled={!text.trim() || busy}
              className="flex items-center justify-center gap-2 rounded-lg bg-amber-200/25 px-3 py-2 text-xs font-medium ring-1 ring-amber-200/50 transition hover:bg-amber-200/35 disabled:opacity-40"
            >
              {busy ? <LoaderCircle aria-hidden className="size-3.5 animate-spin" /> : <Sparkles aria-hidden className="size-3.5" />}
              {busy ? 'Ordenando lo que dijiste…' : aiEnabled ? 'Ordenar con IA' : 'Ordenar'}
            </button>
          </div>
        ) : (
          <Review lines={lines} setLines={setLines} lots={state.lots} settings={state.settings} notice={notice} />
        )}
      </div>

      {lines !== null && (
        <div className="mt-3 flex gap-2 border-t border-white/10 pt-3">
          <button type="button" onClick={() => setLines(null)} className="rounded-lg bg-white/10 px-3 py-2 text-xs ring-1 ring-white/15 transition hover:bg-white/20">
            Volver a dictar
          </button>
          <button
            type="button"
            onClick={save}
            disabled={ready.length === 0}
            className="flex-1 rounded-lg bg-amber-200/25 px-3 py-2 text-xs font-medium ring-1 ring-amber-200/50 transition hover:bg-amber-200/35 disabled:opacity-40"
          >
            {ready.length === 0
              ? 'Corrige las filas marcadas'
              : `Registrar ${ready.length} ${ready.length === 1 ? 'producto' : 'productos'}${ready.length < lines.length ? ` (faltan ${lines.length - ready.length})` : ''}`}
          </button>
        </div>
      )}
    </Modal>
  )
}

/* ------------------------------------------ revisión ------------------------------------------ */

function Review({ lines, setLines, lots, settings, notice }: { lines: Line[]; setLines: (lines: Line[]) => void; lots: Lot[]; settings: Record<string, ProductSettings>; notice: string | null }) {
  const update = (key: string, patch: Partial<Line>) => setLines(lines.map((line) => (line.key === key ? { ...line, ...patch } : line)))
  return (
    <div className="flex flex-col gap-2">
      {notice && <p className="rounded-lg bg-hud-warn/10 px-2.5 py-1.5 text-[0.7rem] select-text break-words leading-snug text-hud-warn ring-1 ring-hud-warn/30">{notice}</p>}
      {lines.length === 0 && <p className="py-4 text-center text-xs text-hud-muted">No encontré productos en el texto. Vuelve a dictar con cantidades, por ejemplo «2 kilos de tomate».</p>}
      <AnimatePresence initial={false}>
        {lines.map((line) => (
          <motion.div key={line.key} layout initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, height: 0 }}>
            <LineRow line={line} lots={lots} settings={settings} onChange={(patch) => update(line.key, patch)} onRemove={() => setLines(lines.filter((entry) => entry.key !== line.key))} />
          </motion.div>
        ))}
      </AnimatePresence>
      <button
        type="button"
        onClick={() => setLines([...lines, lineFrom({ heard: '', name: '', articleId: null, quantity: 1, unit: 'unidad' }, settings)])}
        className="flex items-center gap-1 self-start text-[0.7rem] text-hud-muted transition hover:text-hud-foreground"
      >
        <Plus className="size-3" />
        Agregar otra fila
      </button>
    </div>
  )
}

function LineRow({ line, lots, settings, onChange, onRemove }: { line: Line; lots: Lot[]; settings: Record<string, ProductSettings>; onChange: (patch: Partial<Line>) => void; onRemove: () => void }) {
  const article = articleOf(line)
  const choices = article ? unitChoices(article, settings[article.id]) : []
  const amount = article ? amountFor(article, line.qty, line.unitId, lots, settings[article.id]) : null
  const problem = lineProblem(line, lots, settings)
  const [qtyText, setQtyText] = useState(String(line.qty))
  const [priceText, setPriceText] = useState(line.price ? String(line.price) : '')
  // El precio se recalcula solo (marca × cantidad) hasta que alguien lo escribe o lo dictó.
  const [priceTouched, setPriceTouched] = useState(() => line.price !== null && (!article || suggestedPrice(article, line) !== line.price))
  const change = (patch: Partial<Line>) => {
    const next = { ...line, ...patch }
    const nextArticle = articleOf(next)
    if (!priceTouched && !('price' in patch)) {
      const price = nextArticle ? suggestedPrice(nextArticle, next) : null
      if (price !== line.price) {
        patch = { ...patch, price }
        setPriceText(price ? String(price) : '')
      }
    }
    onChange(patch)
  }
  // Todos los productos por zona; los que no están en ninguna (las croquetas de la estación de las gatas, papel,
  // limpieza) van en «Otros» para que la fila siempre muestre el producto reconocido.
  const catalog = useMemo(() => {
    const live = articles.filter((entry) => !entry.deletedAt)
    const zoneOf = (entry: (typeof articles)[number]) => shelves.find((shelf) => shelf.id === entry.shelfId)?.zone
    const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name)
    const groups = ZONE_CHOICES.map((zone) => ({ key: zone.zone, label: `${zone.room} · ${zone.label}`, list: live.filter((entry) => zoneOf(entry) === zone.zone).sort(byName) }))
    const known = new Set<string>(ZONE_CHOICES.map((zone) => zone.zone))
    const rest = live.filter((entry) => !known.has(zoneOf(entry) ?? '')).sort(byName)
    return rest.length ? [...groups, { key: 'otros', label: 'Otros (gatas, papel, limpieza…)', list: rest }] : groups
    // `articles` cambia cuando la familia crea productos: se recalcula al abrir otra fila.
  }, [line.key])

  const pickArticle = (id: string) => {
    if (id === NEW) {
      const draft = draftArticle({ key: line.key, newName: line.newName || 'Producto nuevo', typeId: line.typeId || 'seco', shelfId: line.shelfId || 'otros-pantry' })
      onChange({ articleId: null, newName: line.newName, typeId: draft.typeId ?? 'seco', shelfId: draft.shelfId, unitId: unitChoices(draft)[0]?.id ?? 'unidad', expiresInDays: defaultExpiry(draft) })
      return
    }
    const next = articles.find((entry) => entry.id === id)
    if (!next) return
    change({ articleId: next.id, unitId: unitIdFor(next, 'unidad', null, settings[next.id]), expiresInDays: defaultExpiry(next), brand: next.brands ? (currentBrand(next)?.name ?? null) : null })
  }
  const setNew = (patch: Partial<Line>) => {
    const next = { ...line, ...patch }
    const draft = draftArticle(next)
    const keepUnit = unitChoices(draft).some((choice) => choice.id === next.unitId)
    onChange({ ...patch, unitId: keepUnit ? next.unitId : (unitChoices(draft)[0]?.id ?? 'unidad'), expiresInDays: 'typeId' in patch ? defaultExpiry(draft) : next.expiresInDays })
  }

  return (
    <div className={`rounded-xl bg-white/6 p-2.5 ring-1 ${problem ? 'ring-hud-warn/50' : 'ring-white/10'}`}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          {line.heard && <p className="mb-1 truncate text-[0.66rem] italic text-hud-muted">«{line.heard}»</p>}
          <select aria-label="Producto" value={line.articleId ?? NEW} onChange={(event) => pickArticle(event.target.value)} className={fieldClass}>
            <option value={NEW} className="bg-stone-900">
              ➕ Producto nuevo{line.newName ? `: ${line.newName}` : ''}
            </option>
            {catalog.map(({ key, label, list }) => (
              <optgroup key={key} label={label} className="bg-stone-900">
                {list.map((entry) => (
                  <option key={entry.id} value={entry.id} className="bg-stone-900">
                    {entry.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>
        <button type="button" onClick={onRemove} aria-label="Quitar fila" className="mt-auto grid size-8 shrink-0 place-items-center rounded-lg text-hud-muted transition hover:bg-white/10 hover:text-hud-danger">
          <Trash2 className="size-3.5" />
        </button>
      </div>

      {line.articleId === null && (
        <div className="mt-1.5 grid grid-cols-3 gap-1.5">
          <input aria-label="Nombre del producto nuevo" value={line.newName} onChange={(event) => setNew({ newName: event.target.value })} placeholder="Nombre" className={fieldClass} />
          <select aria-label="Tipo" value={line.typeId} onChange={(event) => setNew({ typeId: event.target.value })} className={fieldClass}>
            {productTypes.map((type) => (
              <option key={type.id} value={type.id} className="bg-stone-900">
                {type.name}
              </option>
            ))}
          </select>
          <select aria-label="Lugar" value={line.shelfId} onChange={(event) => setNew({ shelfId: event.target.value })} className={fieldClass}>
            {ZONE_CHOICES.map((zone) => (
              <optgroup key={zone.zone} label={zone.label} className="bg-stone-900">
                {shelves
                  .filter((shelf) => shelf.zone === zone.zone)
                  .map((shelf) => (
                    <option key={shelf.id} value={shelf.id} className="bg-stone-900">
                      {shelf.name}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </div>
      )}

      {article && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <input
            inputMode="decimal"
            aria-label="Cantidad"
            value={qtyText}
            onChange={(event) => {
              setQtyText(event.target.value)
              change({ qty: parseQty(event.target.value) })
            }}
            className={`${boxClass} w-16 text-center tabular-nums`}
          />
          <select aria-label="Unidad" value={line.unitId} onChange={(event) => change({ unitId: event.target.value })} className={`${boxClass} min-w-0 flex-1`}>
            {choices.map((choice) => (
              <option key={choice.id} value={choice.id} className="bg-stone-900">
                {choice.label}
              </option>
            ))}
          </select>
          {article.expiry.kind === 'date' && (
            <label className="flex items-center gap-1 text-[0.66rem] text-hud-muted">
              vence en
              <input
                inputMode="numeric"
                aria-label="Días hasta el vencimiento"
                value={line.expiresInDays ?? ''}
                onChange={(event) => onChange({ expiresInDays: event.target.value ? Number(event.target.value.replace(/\D/g, '')) : null })}
                className={`${boxClass} w-12 text-center tabular-nums`}
              />
              días
            </label>
          )}
          <label className="flex items-center gap-1 text-[0.66rem] text-hud-muted">
            comprado
            <input
              type="date"
              aria-label="Día de compra"
              max={localToday()}
              value={line.boughtAt ?? localToday()}
              onChange={(event) => onChange({ boughtAt: validDate(event.target.value) === localToday() ? null : validDate(event.target.value) })}
              className={`${boxClass} w-[8.2rem] px-1.5 tabular-nums [color-scheme:dark]`}
            />
          </label>
        </div>
      )}

      {article && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {article.brands ? (
            <select aria-label="Marca" value={line.brand ?? ''} onChange={(event) => change({ brand: event.target.value || null })} className={`${boxClass} min-w-0 flex-1`}>
              {article.brands.map((brand) => (
                <option key={brand.name} value={brand.name} className="bg-stone-900">
                  {brand.name}
                  {brand.current ? ' (la de ahora)' : ''}
                  {brand.note && !brand.current ? '' : brand.note ? `, ${brand.note}` : ''}
                  {brand.price ? ` · ${formatSoles(brand.price)} el ${article.buy[0]?.label.toLowerCase() ?? 'envase'}` : ''}
                </option>
              ))}
              {line.brand && !article.brands.some((brand) => brand.name === line.brand) && (
                <option value={line.brand} className="bg-stone-900">
                  {line.brand}
                </option>
              )}
            </select>
          ) : (
            <input
              aria-label="Marca"
              placeholder="Marca (opcional)"
              value={line.brand ?? ''}
              onChange={(event) => onChange({ brand: event.target.value.trim() ? event.target.value : null })}
              className={`${boxClass} min-w-0 flex-1`}
            />
          )}
          <label className="flex items-center gap-1 text-[0.66rem] text-hud-muted">
            pagado S/
            <input
              inputMode="decimal"
              aria-label="Precio pagado en soles"
              placeholder="—"
              value={priceText}
              onChange={(event) => {
                setPriceText(event.target.value)
                setPriceTouched(true)
                const value = Number(event.target.value.replace(',', '.'))
                onChange({ price: event.target.value.trim() && Number.isFinite(value) && value > 0 ? value : null })
              }}
              className={`${boxClass} w-16 text-center tabular-nums`}
            />
          </label>
        </div>
      )}
      <p className={`mt-1 text-[0.68rem] ${problem ? 'text-hud-warn' : 'text-hud-muted'}`}>
        {problem ?? (amount?.label ? `= ${amount.label}${article && line.articleId ? '' : ` · nuevo en ${shelves.find((shelf) => shelf.id === line.shelfId)?.name ?? ''}`}` : '')}
      </p>
    </div>
  )
}
