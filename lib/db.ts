import { ensureSession } from './auth'
import { firebaseConfigured, getFirebaseApp } from './firebase'
import type { Article, Measure, ProductSettings } from './catalog'
import type { Hamper } from './hampers'
import type { HistoryEntry, Lot, Movement, MovementKind } from './lots'

/* Capa de Firestore. Colecciones:
   - lots/{lotId}              → cada compra es un lote: cantidad, vencimiento y observaciones (base del aprendizaje)
   - movements/{auto}          → historial unificado (crear / editar / borrar / uso / revisión / canastas), con quién y cuándo.
                                 Solo se agrega: nunca se edita ni se borra.
   (Los lotes tampoco se borran: `deletedAt` los oculta y se pueden restaurar.)
   - products/{id}             → productos nuevos creados por la familia (con sus reglas ya copiadas); `deletedAt` = archivado
   - hampers/{id}              → nivel de llenura de cada canasta de ropa sucia (mama, nosotras, hermanos)
   - petTracker/{YYYY-MM-DD}   → { entries: { "Gata:Turno": { by, at } } }, un documento por día
   - productSettings/{id}      → medidas de cocina y frasco que la familia ajusta (taza = 190 g, frasco = 400 g)
   (users/ guarda los PIN.) */

export type FeedingEntry = { by: string; at: string }
export type RemoteFeeding = Record<string, FeedingEntry>
type OnError = (error: unknown) => void

const TZ = 'America/Lima'

/** Día en hora de Lima (YYYY-MM-DD): las casillas de las gatas se reinician cuando cambia. */
export const dayKey = (date = new Date()) => date.toLocaleDateString('en-CA', { timeZone: TZ })

/** Milisegundos hasta la próxima medianoche de Lima. */
export function msUntilMidnight(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(now)
  const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value ?? 0)
  return (86400 - (part('hour') * 3600 + part('minute') * 60 + part('second'))) * 1000 + 500
}

async function connect() {
  await ensureSession()
  const fs = await import('firebase/firestore')
  return { fs, db: fs.getFirestore(getFirebaseApp()) }
}

const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null)
const str = (value: unknown) => (typeof value === 'string' ? value : null)

function parseLot(id: string, data: Record<string, unknown>): Lot | null {
  const articleId = str(data.articleId)
  const boughtAt = str(data.boughtAt)
  const initial = num(data.initial)
  const amount = num(data.amount)
  if (!articleId || !boughtAt || initial === null || amount === null) return null
  const checks: Lot['checks'] = Array.isArray(data.checks)
    ? data.checks.flatMap((entry) => {
        const at = str((entry as Record<string, unknown>)?.at)
        const value = num((entry as Record<string, unknown>)?.amount)
        const kind = (entry as Record<string, unknown>)?.kind
        if (!at || value === null) return []
        return kind === 'transfer' || kind === 'discard' ? [{ at, amount: value, kind }] : [{ at, amount: value }]
      })
    : []
  return {
    id,
    articleId,
    boughtAt,
    initial,
    amount,
    checkedAt: str(data.checkedAt) ?? boughtAt,
    checks: checks.length ? checks : [{ at: boughtAt, amount: initial }],
    expiresAt: str(data.expiresAt),
    openedAt: str(data.openedAt),
    closedAt: str(data.closedAt),
    kg: num(data.kg),
    by: str(data.by) ?? '',
    deletedAt: str(data.deletedAt),
    ripe: parseRipe(data.ripe),
    parentLotId: str(data.parentLotId),
    ...(str(data.brand) ? { brand: str(data.brand) as string } : {}),
    ...(num(data.price) !== null ? { price: num(data.price) as number } : {}),
  }
}

function parseRipe(value: unknown): Lot['ripe'] {
  const data = value as Record<string, unknown> | null
  const score = num(data?.score)
  const at = str(data?.at)
  return score !== null && at ? { score, at } : null
}

/** Escucha los lotes en vivo. Si la colección está vacía, la siembra con `seed`. */
export function subscribeLots(seed: Lot[], onData: (lots: Lot[]) => void, onError: OnError): () => void {
  if (!firebaseConfigured) return () => {}
  let cancelled = false
  let unsubscribe = () => {}
  let seeding = false
  let toppedUp = false

  connect()
    .then(async ({ fs, db }) => {
      // Tras «Empezar de cero» (meta/inventory) la casa ya no usa el inventario de ejemplo: no se siembra ni se rellena.
      // Se vuelve a consultar justo antes de escribir: otro dispositivo pudo empezar de cero mientras esta pestaña seguía abierta.
      let fresh = false
      const checkFresh = async () => {
        if (!fresh) fresh = await fs.getDoc(fs.doc(db, 'meta', 'inventory')).then((meta) => meta.exists(), () => true)
        return fresh
      }
      await checkFresh()
      if (cancelled) return
      unsubscribe = fs.onSnapshot(
        fs.collection(db, 'lots'),
        (snapshot) => {
          if (snapshot.empty) {
            if (fresh) {
              if (!snapshot.metadata.fromCache) onData([])
              return
            }
            // Una caché vacía no significa que el servidor esté vacío: solo sembramos con datos del servidor.
            if (snapshot.metadata.fromCache || seeding) return
            seeding = true
            void checkFresh().then((started) => {
              if (started) return onData([])
              const batch = fs.writeBatch(db)
              for (const lot of seed) batch.set(fs.doc(db, 'lots', lot.id), { ...lot, updatedAt: fs.serverTimestamp() })
              batch.commit().catch(onError)
            })
            return
          }
          const lots: Lot[] = []
          snapshot.forEach((entry) => {
            const lot = parseLot(entry.id, entry.data())
            if (lot) lots.push(lot)
          })
          // Insumos nuevos del catálogo (p. ej. el baño) que aún no tienen ningún lote: se siembran una sola vez.
          if (!fresh && !snapshot.metadata.fromCache && !toppedUp) {
            const missing = seed.filter((lot) => !lots.some((entry) => entry.articleId === lot.articleId))
            if (missing.length) {
              toppedUp = true
              void checkFresh().then((started) => {
                if (started) return
                const batch = fs.writeBatch(db)
                for (const lot of missing) batch.set(fs.doc(db, 'lots', lot.id), { ...lot, updatedAt: fs.serverTimestamp() })
                batch.commit().catch(onError)
              })
            }
          }
          onData(lots)
        },
        onError,
      )
    })
    .catch(onError)

  return () => {
    cancelled = true
    unsubscribe()
  }
}

/** Guarda los lotes que cambiaron y deja constancia de cada movimiento. */
export async function saveLots(changed: Lot[], movements: Movement[], by: string) {
  if (changed.length === 0) return
  const { fs, db } = await connect()
  const batch = fs.writeBatch(db)
  for (const lot of changed) batch.set(fs.doc(db, 'lots', lot.id), { ...lot, updatedAt: fs.serverTimestamp(), updatedBy: by })
  for (const movement of movements) batch.set(fs.doc(fs.collection(db, 'movements')), movementDoc(fs, movement, by))
  await batch.commit()
}

function movementDoc(fs: typeof import('firebase/firestore'), movement: Movement, by: string) {
  // Firestore no acepta `undefined`: el detalle solo se guarda si existe.
  return {
    articleId: movement.articleId,
    lotId: movement.lotId,
    kind: movement.kind,
    amount: movement.amount,
    ...(movement.detail ? { detail: movement.detail } : {}),
    ...(movement.qty !== undefined ? { qty: movement.qty } : {}),
    ...(movement.measureId ? { measureId: movement.measureId } : {}),
    ...(movement.source ? { source: movement.source } : {}),
    by,
    at: fs.serverTimestamp(),
    day: dayKey(),
  }
}

/** Registra movimientos que no cambian lotes (p. ej. las canastas de ropa sucia). */
export async function saveMovements(movements: Movement[], by: string) {
  if (movements.length === 0) return
  const { fs, db } = await connect()
  const batch = fs.writeBatch(db)
  for (const movement of movements) batch.set(fs.doc(fs.collection(db, 'movements')), movementDoc(fs, movement, by))
  await batch.commit()
}

// Debe incluir todos los tipos de MovementKind: el que falte se descarta al leer el historial de Firestore.
const KINDS: MovementKind[] = ['create', 'buy', 'use', 'check', 'transfer', 'finish', 'discard', 'edit', 'delete', 'restore', 'hamper', 'loan']

/** Escucha en vivo los últimos movimientos (el historial unificado). */
export function subscribeHistory(onData: (entries: HistoryEntry[]) => void, onError: OnError, max = 200): () => void {
  if (!firebaseConfigured) return () => {}
  let cancelled = false
  let unsubscribe = () => {}

  connect()
    .then(({ fs, db }) => {
      if (cancelled) return
      unsubscribe = fs.onSnapshot(
        fs.query(fs.collection(db, 'movements'), fs.orderBy('at', 'desc'), fs.limit(max)),
        (snapshot) => {
          const entries: HistoryEntry[] = []
          snapshot.forEach((entry) => {
            const data = entry.data()
            const kind = KINDS.find((value) => value === data.kind)
            const articleId = str(data.articleId)
            if (!kind || !articleId) return
            const at = typeof data.at?.toDate === 'function' ? (data.at.toDate() as Date).toISOString() : new Date().toISOString()
            entries.push({ id: entry.id, articleId, lotId: str(data.lotId) ?? '', kind, amount: num(data.amount) ?? 0, detail: str(data.detail) ?? undefined, by: str(data.by) ?? '', at })
          })
          onData(entries)
        },
        onError,
      )
    })
    .catch(onError)

  return () => {
    cancelled = true
    unsubscribe()
  }
}

/** Escucha en vivo las comidas marcadas para el día `day`. */
export function subscribeFeeding(day: string, onData: (feeding: RemoteFeeding) => void, onError: OnError): () => void {
  if (!firebaseConfigured) return () => {}
  let cancelled = false
  let unsubscribe = () => {}

  connect()
    .then(({ fs, db }) => {
      if (cancelled) return
      unsubscribe = fs.onSnapshot(
        fs.doc(db, 'petTracker', day),
        (snapshot) => onData((snapshot.exists() ? snapshot.data().entries : null) ?? {}),
        onError,
      )
    })
    .catch(onError)

  return () => {
    cancelled = true
    unsubscribe()
  }
}

/** Marca (`entry`) o desmarca (`null`) una comida de las gatas en el día `day`. */
export async function saveFeeding(day: string, key: string, entry: FeedingEntry | null) {
  const { fs, db } = await connect()
  await fs.setDoc(
    fs.doc(db, 'petTracker', day),
    { entries: { [key]: entry ?? fs.deleteField() }, updatedAt: fs.serverTimestamp() },
    { merge: true },
  )
}

function parseHamper(id: string, data: Record<string, unknown>): Hamper | null {
  const level = num(data.level)
  if (level === null) return null
  const updatedAt = str(data.updatedAt) ?? ''
  return {
    id,
    level,
    updatedAt,
    emptiedAt: str(data.emptiedAt) ?? updatedAt,
    cycles: Array.isArray(data.cycles) ? data.cycles.filter((value): value is number => typeof value === 'number') : [],
    by: str(data.by) ?? '',
  }
}

/** Escucha en vivo las canastas de ropa sucia. Las que falten se siembran con `seed`. */
export function subscribeHampers(seed: Hamper[], onData: (hampers: Hamper[]) => void, onError: OnError): () => void {
  if (!firebaseConfigured) return () => {}
  let cancelled = false
  let unsubscribe = () => {}
  let seeding = false

  connect()
    .then(({ fs, db }) => {
      if (cancelled) return
      unsubscribe = fs.onSnapshot(
        fs.collection(db, 'hampers'),
        (snapshot) => {
          const found: Hamper[] = []
          snapshot.forEach((entry) => {
            const hamper = parseHamper(entry.id, entry.data())
            if (hamper) found.push(hamper)
          })
          const missing = seed.filter((entry) => !found.some((hamper) => hamper.id === entry.id))
          if (missing.length && !snapshot.metadata.fromCache && !seeding) {
            seeding = true
            const batch = fs.writeBatch(db)
            for (const hamper of missing) batch.set(fs.doc(db, 'hampers', hamper.id), { ...hamper, updatedAtServer: fs.serverTimestamp() })
            batch.commit().catch(onError)
          }
          onData([...found, ...missing].sort((a, b) => seed.findIndex((x) => x.id === a.id) - seed.findIndex((x) => x.id === b.id)))
        },
        onError,
      )
    })
    .catch(onError)

  return () => {
    cancelled = true
    unsubscribe()
  }
}

export async function saveHamper(hamper: Hamper, by: string) {
  const { fs, db } = await connect()
  await fs.setDoc(fs.doc(db, 'hampers', hamper.id), { ...hamper, updatedBy: by, updatedAtServer: fs.serverTimestamp() })
}

/* ------------------------------ productos nuevos ------------------------------ */

const TRACKING = ['units', 'measure']

function parseProduct(id: string, data: Record<string, unknown>): Article | null {
  const name = str(data.name)
  const shelfId = str(data.shelfId)
  const unit = data.unit
  if (!name || !shelfId || !Array.isArray(unit) || unit.length !== 2 || typeof data.tracking !== 'string' || !TRACKING.includes(data.tracking)) return null
  const expiry = data.expiry as { kind?: string; days?: number } | undefined
  return {
    ...(JSON.parse(JSON.stringify(data)) as Partial<Article>),
    id,
    name,
    shelfId,
    tracking: data.tracking as Article['tracking'],
    unit: [String(unit[0]), String(unit[1])],
    buy: Array.isArray(data.buy) ? (data.buy as Article['buy']) : [],
    use: Array.isArray(data.use) ? (data.use as Article['use']) : [],
    expiry: expiry?.kind === 'date' || expiry?.kind === 'shelf' ? { kind: expiry.kind, days: Number(expiry.days) || 0 } : { kind: 'none' },
    custom: true,
    deletedAt: str(data.deletedAt),
  }
}

/** Escucha en vivo los productos nuevos (vivos y archivados). */
export function subscribeProducts(onData: (products: Article[]) => void, onError: OnError): () => void {
  if (!firebaseConfigured) return () => {}
  let cancelled = false
  let unsubscribe = () => {}
  connect()
    .then(({ fs, db }) => {
      if (cancelled) return
      unsubscribe = fs.onSnapshot(
        fs.collection(db, 'products'),
        (snapshot) => {
          const products: Article[] = []
          snapshot.forEach((entry) => {
            const product = parseProduct(entry.id, entry.data())
            if (product) products.push(product)
          })
          onData(products)
        },
        onError,
      )
    })
    .catch(onError)
  return () => {
    cancelled = true
    unsubscribe()
  }
}

/** Guarda en un solo lote productos, lotes y movimientos de un mismo cambio. */
export async function saveCatalogChange(change: { products: Article[]; lots: Lot[]; movements: Movement[] }, by: string) {
  if (change.products.length + change.lots.length + change.movements.length === 0) return
  const { fs, db } = await connect()
  const batch = fs.writeBatch(db)
  for (const product of change.products) batch.set(fs.doc(db, 'products', product.id), { ...JSON.parse(JSON.stringify(product)), updatedBy: by, updatedAtServer: fs.serverTimestamp() })
  for (const lot of change.lots) batch.set(fs.doc(db, 'lots', lot.id), { ...lot, updatedAt: fs.serverTimestamp() })
  for (const movement of change.movements) batch.set(fs.doc(fs.collection(db, 'movements')), movementDoc(fs, movement, by))
  await batch.commit()
}

/* ------------------------------ medidas y frasco ------------------------------ */

function parseMeasures(value: unknown): Measure[] | undefined {
  if (!Array.isArray(value)) return undefined
  const list = value.flatMap((entry) => {
    const data = entry as Record<string, unknown>
    const id = str(data?.id)
    const amount = num(data?.amount)
    const label = data?.label
    return id && amount !== null && amount > 0 && Array.isArray(label) && label.length === 2 ? [{ id, amount, label: [String(label[0]), String(label[1])] as [string, string] }] : []
  })
  return list.length ? list : undefined
}

function parseSettings(data: Record<string, unknown>): ProductSettings {
  const settings: ProductSettings = {}
  const measures = parseMeasures(data.measures)
  if (measures) settings.measures = measures
  if (data.container === null) settings.container = null
  else if (data.container && typeof data.container === 'object') {
    const container = data.container as Record<string, unknown>
    const label = str(container.label)
    const amount = num(container.amount)
    if (label && amount !== null && amount > 0) settings.container = { label, amount }
  }
  return settings
}

/** Escucha en vivo los ajustes de medidas y frascos de cada producto. */
export function subscribeSettings(onData: (settings: Record<string, ProductSettings>) => void, onError: OnError): () => void {
  if (!firebaseConfigured) return () => {}
  let cancelled = false
  let unsubscribe = () => {}
  connect()
    .then(({ fs, db }) => {
      if (cancelled) return
      unsubscribe = fs.onSnapshot(
        fs.collection(db, 'productSettings'),
        (snapshot) => {
          const all: Record<string, ProductSettings> = {}
          snapshot.forEach((entry) => {
            all[entry.id] = parseSettings(entry.data())
          })
          onData(all)
        },
        onError,
      )
    })
    .catch(onError)
  return () => {
    cancelled = true
    unsubscribe()
  }
}

/** Guarda los ajustes de un producto y deja constancia en el historial. */
export async function saveSettings(articleId: string, settings: ProductSettings, movements: Movement[], by: string) {
  const { fs, db } = await connect()
  const batch = fs.writeBatch(db)
  batch.set(fs.doc(db, 'productSettings', articleId), { ...JSON.parse(JSON.stringify(settings)), ...(settings.container === null ? { container: null } : {}), updatedBy: by, updatedAt: fs.serverTimestamp() })
  for (const movement of movements) batch.set(fs.doc(fs.collection(db, 'movements')), movementDoc(fs, movement, by))
  await batch.commit()
}

/* ------------------------------ empezar de cero ------------------------------ */

/** Qué se puede limpiar. Las canastas no se borran: vuelven a quedar vacías. */
export type ResetScope = 'lots' | 'movements' | 'products' | 'productSettings' | 'hampers' | 'petTracker'
export const RESET_COLLECTIONS: ResetScope[] = ['lots', 'movements', 'products', 'productSettings', 'hampers', 'petTracker']

/** Convierte lo que devuelve Firestore (marcas de tiempo incluidas) a JSON simple para el respaldo. */
function plain(value: unknown): unknown {
  if (value && typeof value === 'object') {
    const maybe = value as { toDate?: () => Date }
    if (typeof maybe.toDate === 'function') return maybe.toDate().toISOString()
    if (Array.isArray(value)) return value.map(plain)
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, entry]) => [key, plain(entry)]))
  }
  return value
}

/** Cuántos documentos hay en cada colección (para mostrarlo antes de limpiar). */
export async function countCollections(scopes: ResetScope[]): Promise<Record<string, number>> {
  if (!firebaseConfigured) return {}
  const { fs, db } = await connect()
  const counts: Record<string, number> = {}
  for (const scope of scopes) counts[scope] = (await fs.getCountFromServer(fs.collection(db, scope))).data().count
  return counts
}

/** Copia completa de las colecciones elegidas, lista para descargar como JSON antes de borrar. */
export async function backupCollections(scopes: ResetScope[]): Promise<Record<string, Record<string, unknown>[]>> {
  if (!firebaseConfigured) return {}
  const { fs, db } = await connect()
  const out: Record<string, Record<string, unknown>[]> = {}
  for (const scope of scopes) {
    const snapshot = await fs.getDocs(fs.collection(db, scope))
    out[scope] = snapshot.docs.map((entry) => ({ id: entry.id, ...(plain(entry.data()) as Record<string, unknown>) }))
  }
  return out
}

/**
 * Borra de verdad las colecciones elegidas (de 400 en 400), deja las canastas vacías y marca `meta/inventory`
 * para que la app no vuelva a sembrar el inventario de ejemplo. Solo la administradora puede (ver FIRESTORE.md).
 */
export async function resetCollections(scopes: ResetScope[], hampers: Hamper[], by: string, onProgress?: (text: string) => void) {
  if (!firebaseConfigured) return
  const { fs, db } = await connect()
  for (const scope of scopes) {
    if (scope === 'hampers') continue
    const snapshot = await fs.getDocs(fs.collection(db, scope))
    for (let start = 0; start < snapshot.docs.length; start += 400) {
      const batch = fs.writeBatch(db)
      for (const entry of snapshot.docs.slice(start, start + 400)) batch.delete(entry.ref)
      await batch.commit()
      onProgress?.(`${scope}: ${Math.min(start + 400, snapshot.docs.length)} de ${snapshot.docs.length}`)
    }
  }
  const batch = fs.writeBatch(db)
  if (scopes.includes('hampers')) for (const hamper of hampers) batch.set(fs.doc(db, 'hampers', hamper.id), { ...hamper, updatedBy: by, updatedAtServer: fs.serverTimestamp() })
  batch.set(fs.doc(db, 'meta', 'inventory'), { resetAt: fs.serverTimestamp(), resetBy: by, cleared: scopes })
  batch.set(fs.doc(fs.collection(db, 'movements')), movementDoc(fs, { articleId: 'meta:inventory', lotId: '', kind: 'edit', amount: 0, detail: `Se empezó de cero (${scopes.join(', ')})` }, by))
  await batch.commit()
}

