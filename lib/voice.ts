import { type Article, articleById, articles, brandByName, buyAmount, type BuyOption, currentBrand, findBrand, formatAmount, formatSoles, measuresOf, type ProductSettings, shelves, zoneOfShelf } from './catalog'
import { DEFAULT_SHELF, nameCase, recognize } from './dictionary'
import { learnedPerKg, type Lot, type LotAction } from './lots'
import { buildArticle, draftForType, productTypeById, productTypes } from './product-types'

/* Dictado al inventario: lo que la persona dijo («2 kilos de tomate, una plancha de huevos…») se convierte en
   filas editables y, al confirmar, en compras (lotes) del catálogo o en productos nuevos con su compra.
   La IA (lib/ai.ts) o el intérprete local de este archivo solo proponen; las cantidades en unidad base
   siempre las calcula este archivo con las reglas del catálogo. */

/** «Compré»: compras nuevas · «Hay en casa»: lo que hay hoy (para empezar de cero). */
export type VoiceMode = 'compra' | 'inventario'

/** Unidad que dijo la persona. `presentacion` y `medida` llevan el id en `optionId` («plancha», «taza»). */
export const VOICE_UNITS = ['unidad', 'docena', 'g', 'kg', 'ml', 'l', 'presentacion', 'medida'] as const
export type VoiceUnit = (typeof VOICE_UNITS)[number]

/** Lo que propone el intérprete por cada producto mencionado. */
export type Heard = {
  heard: string
  name: string
  articleId: string | null
  quantity: number
  unit: VoiceUnit
  optionId?: string | null
  typeId?: string | null
  shelfId?: string | null
  /** Día de compra si se dijo («el 23 de diciembre», «hace dos semanas»), YYYY-MM-DD. */
  boughtAt?: string | null
  /** Tamaño de UN envase en gramos o mililitros si se dijo («costal de 48 kilos» → 48000). */
  size?: number | null
  /** Marca dicha («de la marca Supercat») y precio total en soles si se dijo («a 60 soles»). */
  brand?: string | null
  price?: number | null
}

/** Una opción del selector de unidad de una fila. */
export type UnitChoice = { id: string; label: string }

/** Fila editable de la revisión. `articleId = null` → producto nuevo con `newName`, `typeId` y `shelfId`. */
export type Line = {
  key: string
  heard: string
  articleId: string | null
  newName: string
  typeId: string
  shelfId: string
  qty: number
  unitId: string
  expiresInDays: number | null
  /** Día de compra (YYYY-MM-DD); null = hoy. El vencimiento se cuenta desde ese día. */
  boughtAt: string | null
  /** Marca y lo pagado en soles por toda la fila (opcionales). */
  brand: string | null
  price: number | null
}

/* -------------------------------------- texto -------------------------------------- */

export const norm = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñ.,/ ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
const singular = (word: string) => (word.length > 4 && /[^aeiou]es$/.test(word) ? word.slice(0, -2) : word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word)
const words = (text: string) => norm(text).split(' ').filter(Boolean).map(singular)

/* ------------------------------ buscar en el catálogo ------------------------------ */

const live = () => articles.filter((article) => !article.deletedAt)

/** El producto del catálogo que mejor calza con un nombre dicho («tomates», «arroz», «huevo»), o null. */
export function matchArticle(name: string): Article | null {
  // Una marca conocida decide sola: «Supercat» son las croquetas.
  const branded = findBrand(name, live())
  if (branded) return branded.article
  const said = words(name)
  if (said.length === 0) return null
  const saidText = said.join(' ')
  let best: { article: Article; score: number } | null = null
  for (const article of live()) {
    const own = words(article.name)
    const ownText = own.join(' ')
    const nouns = article.tracking === 'units' ? [singular(norm(article.unit[0])), singular(norm(article.unit[1]))] : []
    let score = 0
    if (ownText === saidText) score = 100
    else if (ownText.startsWith(`${saidText} `) || saidText.startsWith(`${ownText} `)) score = 70
    else {
      const shared = said.filter((word) => word.length > 2 && (own.includes(word) || nouns.includes(word))).length
      if (shared) score = 40 * (shared / Math.max(said.length, own.length)) + (own[0] === said[0] ? 15 : 0)
    }
    if (score > (best?.score ?? 0)) best = { article, score }
  }
  return best && best.score >= 25 ? best.article : null
}

/* ------------------------------------ unidades ------------------------------------ */

/** Opciones de unidad de un producto: presentaciones de compra, medidas de cocina y su unidad base. */
export function unitChoices(article: Article, settings?: ProductSettings): UnitChoice[] {
  const choices: UnitChoice[] = []
  if (article.tracking === 'units') choices.push({ id: 'unidad', label: article.unit[1] })
  for (const option of article.buy) if (option.amount !== undefined || option.kg !== undefined) choices.push({ id: `p:${option.id}`, label: option.label })
  if (article.tracking === 'measure') {
    for (const measure of measuresOf(article, settings)) choices.push({ id: `m:${measure.id}`, label: measure.label[1] })
    if (article.unit[0] === 'ml') choices.push({ id: 'ml', label: 'ml' }, { id: 'l', label: 'litros' })
    else choices.push({ id: 'g', label: 'g' }, { id: 'kg', label: 'kilos' })
  } else {
    choices.push({ id: 'kg', label: 'kilos' })
    if (article.unit[0] !== 'docena') choices.push({ id: 'docena', label: 'docenas' })
  }
  return choices
}

const optionByWord = (article: Article, word: string | null | undefined): BuyOption | null => {
  if (!word) return null
  const key = norm(word)
  const parts = key.split(' ').map(singular)
  const labelWords = (option: BuyOption) => norm(option.label).split(' ').map(singular)
  return (
    article.buy.find((option) => option.id === word || norm(option.id) === key) ??
    article.buy.find((option) => parts.every((part) => labelWords(option).includes(part))) ??
    article.buy.find((option) => labelWords(option).includes(parts[0])) ??
    null
  )
}

/** De lo que dijo la persona («plancha», «kg», «taza») al id del selector de unidad del producto. */
export function unitIdFor(article: Article, unit: VoiceUnit, optionId: string | null | undefined, settings?: ProductSettings): string {
  const ids = unitChoices(article, settings).map((choice) => choice.id)
  const first = ids[0]
  const has = (id: string) => (ids.includes(id) ? id : null)
  switch (unit) {
    case 'presentacion': {
      const option = optionByWord(article, optionId)
      return (option && has(`p:${option.id}`)) ?? ids.find((id) => id.startsWith('p:')) ?? first
    }
    case 'medida': {
      const measure = measuresOf(article, settings).find((entry) => entry.id === optionId || norm(entry.label[0]) === norm(optionId ?? '') || norm(entry.label[1]) === norm(optionId ?? ''))
      return (measure && has(`m:${measure.id}`)) ?? has('unidad') ?? first
    }
    case 'kg':
    case 'g':
      return has(unit) ?? has(unit === 'kg' ? 'l' : 'ml') ?? first
    case 'l':
    case 'ml':
      return has(unit) ?? has(unit === 'l' ? 'kg' : 'g') ?? first
    case 'docena':
      return has('docena') ?? has('unidad') ?? first
    default:
      // «unidad» en algo que se mide en gramos: la presentación de compra más común (una bolsa, una botella).
      return has('unidad') ?? ids.find((id) => id.startsWith('p:')) ?? first
  }
}

export type Amount = { amount: number; kg: number | null; label: string; warning: string | null }

/** Cantidad en unidad base para `qty` de la unidad elegida. Si no se puede saber (kilos de algo que se cuenta por piezas
    sin dato de piezas por kilo), `amount` es 0 y `warning` explica qué falta. */
export function amountFor(article: Article, qty: number, unitId: string, lots: Lot[], settings?: ProductSettings): Amount {
  const round = (value: number) => Math.round(value * 1000) / 1000
  const label = (amount: number) => formatAmount(article, amount)
  if (!(qty > 0)) return { amount: 0, kg: null, label: '', warning: 'Falta la cantidad' }
  const perKg = learnedPerKg(lots, article) ?? article.perKg ?? null
  if (unitId.startsWith('p:')) {
    const option = article.buy.find((entry) => `p:${entry.id}` === unitId)
    if (!option) return { amount: 0, kg: null, label: '', warning: 'Elige la presentación' }
    if (option.amount === undefined && article.tracking === 'units' && !perKg) return { amount: 0, kg: null, label: '', warning: '¿Cuántas piezas trae? Elige «unidades»' }
    const amount = round(buyAmount(article, option, perKg) * qty)
    return { amount, kg: option.kg ? round(option.kg * qty) : null, label: label(amount), warning: null }
  }
  if (unitId.startsWith('m:')) {
    const measure = measuresOf(article, settings).find((entry) => `m:${entry.id}` === unitId)
    if (!measure) return { amount: 0, kg: null, label: '', warning: 'Elige la medida' }
    const amount = round(measure.amount * qty)
    return { amount, kg: null, label: label(amount), warning: null }
  }
  if (article.tracking === 'measure') {
    const factor = unitId === 'kg' || unitId === 'l' ? 1000 : 1
    const amount = round(qty * factor)
    return { amount, kg: null, label: label(amount), warning: null }
  }
  // Se cuenta por piezas
  if (unitId === 'docena') return { amount: qty * 12, kg: null, label: label(qty * 12), warning: null }
  if (unitId === 'kg' || unitId === 'g') {
    const kg = unitId === 'g' ? qty / 1000 : qty
    if (!perKg) return { amount: 0, kg, label: '', warning: `Se cuenta en ${article.unit[1]}: cambia la unidad a «${article.unit[1]}»` }
    const amount = Math.max(1, Math.round(kg * perKg))
    return { amount, kg: round(kg), label: `≈ ${label(amount)}`, warning: null }
  }
  return { amount: round(qty), kg: null, label: label(qty), warning: null }
}

/* ------------------------------------ filas ------------------------------------ */

const validShelf = (id: string | null | undefined) => (id && shelves.some((shelf) => shelf.id === id) ? id : null)
const validType = (id: string | null | undefined) => (id && productTypeById(id) ? id : null)

/** Días de vencimiento sugeridos para una compra de hoy (null = sin fecha). */
export function defaultExpiry(article: Article): number | null {
  return article.expiry.kind === 'date' ? article.expiry.days : null
}

/** Producto que se crearía para una fila nueva (mismas reglas que «Nuevo producto»). */
export function draftArticle(line: Pick<Line, 'newName' | 'typeId' | 'shelfId' | 'key'>): Article {
  const type = productTypeById(line.typeId) ?? productTypes[0]
  return buildArticle(draftForType(type, { name: nameCase(line.newName), shelfId: line.shelfId }), `p-${line.key.slice(0, 8)}`)
}

/** Lo que propuso el intérprete → fila editable, con el producto del catálogo validado o un producto nuevo bien clasificado. */
export function lineFrom(heard: Heard, settings: Record<string, ProductSettings>, key = crypto.randomUUID()): Line {
  const article = (heard.articleId && articleById(heard.articleId)) || matchArticle(heard.name) || null
  const quantity = heard.quantity > 0 ? heard.quantity : 1
  if (article && !article.deletedAt) {
    return {
      key,
      heard: heard.heard,
      articleId: article.id,
      newName: '',
      typeId: article.typeId ?? '',
      shelfId: article.shelfId,
      qty: quantity,
      unitId: unitIdFor(article, heard.unit, heard.optionId, settings[article.id]),
      expiresInDays: defaultExpiry(article),
      boughtAt: validDate(heard.boughtAt),
      ...brandAndPrice(article, heard, quantity),
      ...sized(article, heard, quantity, settings[article.id]),
    }
  }
  const recognized = recognize(heard.name)
  const typeId = validType(heard.typeId) ?? recognized?.typeId ?? 'seco'
  const shelfId = validShelf(heard.shelfId) ?? (recognized?.typeId === typeId ? validShelf(recognized?.shelfId) : null) ?? DEFAULT_SHELF[typeId] ?? 'otros-pantry'
  const line: Line = { key, heard: heard.heard, articleId: null, newName: nameCase(heard.name), typeId, shelfId, qty: quantity, unitId: 'unidad', expiresInDays: null, boughtAt: validDate(heard.boughtAt), brand: heard.brand ? nameCase(heard.brand) : null, price: validPrice(heard.price) }
  const draft = draftArticle(line)
  return { ...line, unitId: unitIdFor(draft, heard.unit, heard.optionId), expiresInDays: defaultExpiry(draft), ...sized(draft, heard, quantity) }
}

const validPrice = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 100000 ? Math.round(value * 100) / 100 : null)

/**
 * Marca: la que se dijo (con su nombre bien escrito) o, si no se dijo, la que se compra ahora.
 * Precio: el que se dijo o, si es la presentación habitual de una marca con precio, ese precio por la cantidad.
 */
function brandAndPrice(article: Article, heard: Heard, quantity: number): Pick<Line, 'brand' | 'price'> {
  const said = brandByName(article, heard.brand) ?? brandByName(article, heard.heard)
  const brand = said ?? (article.brands ? currentBrand(article) : null)
  const name = brand?.name ?? (heard.brand ? nameCase(heard.brand) : null)
  return { brand: name, price: validPrice(heard.price) ?? (brand?.price ? referencePrice(article, brand.price, quantity, heard) : null) }
}

/** Precio de referencia solo si se compró en la presentación habitual (el costal de 9 kg). */
function referencePrice(article: Article, price: number, quantity: number, heard: Heard): number | null {
  const usual = article.buy[0]
  if (!usual) return null
  const isUsual = heard.size ? Math.abs(buyAmount(article, usual) - heard.size) < 0.5 : heard.unit === 'presentacion' || heard.unit === 'unidad'
  return isUsual ? Math.round(price * quantity * 100) / 100 : null
}

/** Precio sugerido al cambiar la marca, la cantidad o la unidad en la revisión. */
export function suggestedPrice(article: Article, line: Pick<Line, 'brand' | 'qty' | 'unitId'>): number | null {
  const brand = brandByName(article, line.brand)
  const usual = article.buy[0]
  if (!brand?.price || !usual || line.unitId !== `p:${usual.id}`) return null
  return Math.round(brand.price * line.qty * 100) / 100
}

/**
 * «Un costal de 48 kilos»: si hay una presentación de ese tamaño se usa («Costal 25 kg»); si no, se registra el
 * total en kilos o litros (48 kg) en vez de la presentación que no calza.
 */
function sized(article: Article, heard: Heard, quantity: number, settings?: ProductSettings): Partial<Line> {
  const size = heard.size
  if (!size || !(size > 0)) return {}
  const ids = unitChoices(article, settings).map((choice) => choice.id)
  const option = article.buy.find((entry) => Math.abs(buyAmount(article, entry) - size) < 0.5)
  if (option && ids.includes(`p:${option.id}`)) return { unitId: `p:${option.id}`, qty: quantity }
  if (article.tracking !== 'measure') return {}
  const total = quantity * size
  const [big, small] = ids.includes('kg') || ids.includes('g') ? ['kg', 'g'] : ['l', 'ml']
  if (total >= 1000 && ids.includes(big)) return { unitId: big, qty: Math.round(total) / 1000 }
  if (ids.includes(small)) return { unitId: small, qty: Math.round(total) }
  return {}
}

/* -------------------------------------- fechas -------------------------------------- */

const pad = (value: number) => String(value).padStart(2, '0')
/** Fecha local de hoy (Lima), YYYY-MM-DD. */
export const localToday = (now = new Date()) => `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
const shiftDays = (date: string, days: number) => {
  const [year, month, day] = date.split('-').map(Number)
  return localToday(new Date(year, month - 1, day + days))
}
/** Solo fechas reales, no futuras y de hace menos de un año. */
export function validDate(value: unknown, today = localToday()): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const [year, month, day] = value.split('-').map(Number)
  if (localToday(new Date(year, month - 1, day)) !== value) return null
  return value <= today && value >= shiftDays(today, -366) ? value : null
}
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'setiembre', 'octubre', 'noviembre', 'diciembre']
const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado']
const monthIndex = (word: string) => (word === 'septiembre' ? 8 : MONTHS.indexOf(word))

/** Busca cuándo se compró en un texto ya normalizado. Devuelve la fecha y el texto sin esa parte. */
export function extractDate(text: string, today = localToday()): { date: string | null; rest: string } {
  const count = (word: string) => (/^\d+$/.test(word) ? Number(word) : NUMBER_WORDS[word] ?? null)
  const [year] = today.split('-').map(Number)
  const rules: [RegExp, (match: RegExpMatchArray) => string | null][] = [
    // «el miércoles 23 de diciembre del 2026», «23 de diciembre»
    [
      /\b(?:el\s+)?(?:(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo)\s+)?(\d{1,2})\s+de\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|setiembre|septiembre|octubre|noviembre|diciembre)(?:\s+(?:del?|de el)\s+(?:ano\s+)?(\d{4}))?\b/,
      (match) => {
        const monthNumber = monthIndex(match[2]) + 1
        let date = `${match[3] ?? year}-${pad(monthNumber)}-${pad(Number(match[1]))}`
        if (!match[3] && date > today) date = `${year - 1}-${pad(monthNumber)}-${pad(Number(match[1]))}`
        return date
      },
    ],
    // «el 23/12», «23/12/2026»
    [
      /\b(?:el\s+)?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/,
      (match) => {
        const full = match[3] ? (match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3])) : year
        let date = `${full}-${pad(Number(match[2]))}-${pad(Number(match[1]))}`
        if (!match[3] && date > today) date = `${full - 1}-${pad(Number(match[2]))}-${pad(Number(match[1]))}`
        return date
      },
    ],
    // «hace dos semanas», «hace 3 días», «hace un mes»
    [
      /\bhace\s+(\d+|[a-z]+)\s+(dias?|semanas?|mes|meses)\b/,
      (match) => {
        const amount = count(match[1])
        if (amount === null) return null
        const days = match[2].startsWith('dia') ? amount : match[2].startsWith('semana') ? amount * 7 : amount * 30
        return shiftDays(today, -days)
      },
    ],
    [/\bhace\s+(una|un)\s+(semana|mes)\b/, (match) => shiftDays(today, match[2] === 'semana' ? -7 : -30)],
    [/\b(?:la\s+)?semana\s+pasada\b/, () => shiftDays(today, -7)],
    [/\b(?:el\s+)?mes\s+pasado\b/, () => shiftDays(today, -30)],
    [/\b(?:anteayer|antes\s+de\s+ayer|antier)\b/, () => shiftDays(today, -2)],
    [/\bayer\b/, () => shiftDays(today, -1)],
    [/\bhoy(?:\s+dia)?\b/, () => today],
    // «el lunes»: el último lunes que pasó
    [
      /\b(?:el|este)\s+(lunes|martes|miercoles|jueves|viernes|sabado|domingo)(?:\s+pasado)?\b/,
      (match) => {
        const [y, m, d] = today.split('-').map(Number)
        const back = (new Date(y, m - 1, d).getDay() - WEEKDAYS.indexOf(match[1]) + 7) % 7 || 7
        return shiftDays(today, -back)
      },
    ],
  ]
  for (const [pattern, toDate] of rules) {
    const match = text.match(pattern)
    if (!match) continue
    const date = validDate(toDate(match), today)
    return { date, rest: `${text.slice(0, match.index)} ${text.slice((match.index ?? 0) + match[0].length)}`.replace(/\s+/g, ' ').trim() }
  }
  return { date: null, rest: text }
}

/** Producto de la fila (del catálogo o el borrador del nuevo). */
export function articleOf(line: Line): Article | null {
  return line.articleId ? (articleById(line.articleId) ?? null) : line.newName.trim() ? draftArticle(line) : null
}

/** Qué falta para poder registrar una fila (null = lista). */
export function lineProblem(line: Line, lots: Lot[], settings: Record<string, ProductSettings>): string | null {
  const article = articleOf(line)
  if (!article) return 'Falta el nombre del producto'
  return amountFor(article, line.qty, line.unitId, lots, settings[article.id]).warning
}

export type Registration = { kind: 'buy'; action: Extract<LotAction, { type: 'buy' }> } | { kind: 'new'; article: Article; purchase: Extract<LotAction, { type: 'buy' }> }

/** Filas confirmadas → acciones del juego: compras de productos existentes y productos nuevos con su compra. */
export function registrations(lines: Line[], mode: VoiceMode, lots: Lot[], settings: Record<string, ProductSettings>): Registration[] {
  const out: Registration[] = []
  for (const line of lines) {
    const article = articleOf(line)
    if (!article) continue
    const { amount, kg, warning } = amountFor(article, line.qty, line.unitId, lots, settings[article.id])
    if (warning || !(amount > 0)) continue
    const said = line.heard.trim() ? ` («${line.heard.trim()}»)` : ''
    const action: Extract<LotAction, { type: 'buy' }> = {
      type: 'buy',
      articleId: article.id,
      lotId: crypto.randomUUID(),
      amount,
      kg,
      expiresInDays: line.expiresInDays,
      ...(line.boughtAt ? { boughtAt: line.boughtAt } : {}),
      ...(line.brand ? { brand: line.brand } : {}),
      ...(line.price ? { price: line.price } : {}),
      source: 'voz',
      detail: `${mode === 'inventario' ? 'Inventario por voz' : 'Compra por voz'}: ${formatAmount(article, amount)}${line.brand ? ` · ${line.brand}` : ''}${line.price ? ` · ${formatSoles(line.price)}` : ''}${said}`,
    }
    out.push(line.articleId ? { kind: 'buy', action } : { kind: 'new', article, purchase: action })
  }
  return out
}

/* ------------------------------ intérprete local (sin IA) ------------------------------ */

const NUMBER_WORDS: Record<string, number> = {
  un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10,
  once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16, veinte: 20, veinticinco: 25, treinta: 30,
  cuarenta: 40, cincuenta: 50, cien: 100, medio: 0.5, media: 0.5,
}
const UNIT_WORDS: [RegExp, VoiceUnit, string | null][] = [
  [/^(kilos?|kg|kilogramos?|kgs)$/, 'kg', null],
  [/^(gramos?|gr|grs|g)$/, 'g', null],
  [/^(litros?|lt|lts|l)$/, 'l', null],
  [/^(mililitros?|ml)$/, 'ml', null],
  [/^docenas?$/, 'docena', null],
  [/^tazas?$/, 'medida', 'taza'],
  [/^cucharadas?$/, 'medida', 'cda'],
  [/^cucharaditas?$/, 'medida', 'cdta'],
  [/^(unidades?|piezas?)$/, 'unidad', null],
  [/^(planchas?|bolsas?|paquetes?|cajas?|latas?|botellas?|frascos?|sobres?|costal|costales|sacos?|packs?|barras?|rollos?|tarros?|bandejas?|atados?|tubos?|galon|galones|sachets?|bidon|bidones|tapers?)$/, 'presentacion', ''],
]
const FILLER = /^(el|la|los|las|compre|compramos|compraron|compro|traje|trajimos|trajeron|hay|tenemos|tengo|queda|quedan|tambien|ademas|y|e|mas|luego|despues|otro|otra|de|del|se|ya|recien|nos|me)$/
const SIZE_UNITS: Record<string, number> = { kilo: 1000, kilos: 1000, kg: 1000, kgs: 1000, kilogramo: 1000, kilogramos: 1000, gramo: 1, gramos: 1, gr: 1, grs: 1, g: 1, litro: 1000, litros: 1000, lt: 1000, lts: 1000, l: 1000, mililitro: 1, mililitros: 1, ml: 1 }
const PACKAGE = '(?:costal|costales|sacos?|bolsas?|paquetes?|botellas?|galon|galones|bidon|bidones|cajas?|latas?|frascos?|sobres?|packs?|tarros?|bandejas?|baldes?|tapers?)'
const PET = /\b(?:para\s+(?:el|la|los|las|mis|nuestr[oa]s?)?\s*(?:gat[oa]s?|michis?|mininos?|monchi|mandy)|(?:comida|alimento)\s+(?:de|para)\s+(?:los?\s+|las?\s+)?(?:gat[oa]s?|michis?))\b/

/**
 * Quita del fragmento lo que no es el producto y guarda lo útil: cuándo se compró, el tamaño del envase
 * («costal de 48 kilos»), la marca y si era para las gatas.
 */
function strip(text: string, today: string) {
  let rest = norm(text)
  const { date, rest: withoutDate } = extractDate(rest, today)
  rest = withoutDate
    .replace(/\b(?:recien\s+)?(?:comprad[oa]s?|traid[oa]s?)\b/g, ' ')
    .replace(/\bse\s+(?:compro|compraron|trajo|trajeron)\b/g, ' ')
  let pet = false
  if (PET.test(rest)) {
    pet = true
    rest = rest.replace(PET, ' ')
  }
  // Precio: «a 60 soles», «por S/ 60», «costó 60 soles», «60 lucas».
  let price: number | null = null
  const priceMatch =
    rest.match(/\b(?:(?:que\s+)?(?:estaba|esta|costo|cuesta|salio|sale|pague|pagamos|me\s+costo)\s+)?(?:a|en|por)?\s*(?:s\/\.?\s*)?(\d+(?:[.,]\d+)?)\s*(?:soles?|lucas?)\b/) ??
    rest.match(/(?:\b(?:a|en|por)\s+)?s\/\.?\s*(\d+(?:[.,]\d+)?)/)
  if (priceMatch) {
    price = Number(priceMatch[1].replace(',', '.'))
    rest = `${rest.slice(0, priceMatch.index)} ${rest.slice((priceMatch.index ?? 0) + priceMatch[0].length)}`
  }
  // «de la marca Súper Cat»: la marca no es el producto, pero se guarda.
  let brand: string | null = null
  const brandMatch = rest.match(/\b(?:de\s+)?(?:la\s+)?marca\s+([a-z0-9ñ ]*?)(?=\s+(?:para|que|con|y|a|por)\b|$)/)
  if (brandMatch) {
    brand = brandMatch[1].trim() || null
    rest = `${rest.slice(0, brandMatch.index)} ${rest.slice((brandMatch.index ?? 0) + brandMatch[0].length)}`
  }
  // Marcas conocidas dichas sin «marca» («un costal de Supercat»): cuentan como el producto.
  const known = findBrand(rest, live())
  if (known && !brand) brand = known.brand.name
  let size: number | null = null
  const sizeMatch = rest.match(new RegExp(`\\b${PACKAGE}\\b[^0-9]*?\\s(de\\s+(\\d+(?:[.,]\\d+)?)\\s*(kilos?|kgs?|kilogramos?|gramos?|grs?|g|litros?|lts?|l|mililitros?|ml)\\b)`))
  if (sizeMatch) {
    size = Number(sizeMatch[2].replace(',', '.')) * SIZE_UNITS[sizeMatch[3]]
    const start = (sizeMatch.index ?? 0) + sizeMatch[0].length - sizeMatch[1].length
    rest = `${rest.slice(0, start)} ${rest.slice(start + sizeMatch[1].length)}`
  }
  return { rest: rest.replace(/\s+/g, ' ').trim(), date, size, pet, brand, price }
}

/** Intérprete sencillo para cuando no hay IA: «2 kilos de tomate, una plancha de huevos y 3 latas de atún». */
export function parseLocal(text: string, today = localToday()): Heard[] {
  const months = 'enero|febrero|marzo|abril|mayo|junio|julio|agosto|setiembre|septiembre|octubre|noviembre|diciembre'
  const pieces = text
    // «el 14, de diciembre» / «14.\nde diciembre»: que la fecha no se parta.
    .replace(new RegExp(`(\\d{1,2})\\s*[.,;]?\\s+de\\s+(${months})`, 'gi'), '$1 de $2')
    // «kilo y medio», «dos y media»: que la «y» no corte el producto en dos.
    .replace(/\s+y\s+(medi[oa])\b/gi, ' y_$1')
    .split(/[,;\n]+|\.(?=\s)|\s+y\s+(?=(?:(?:se\s+)?(?:compr|traj|hay\b|tenemos\b|tambien\b|ademas\b)|(?:el|la|este|esta)\s+(?:\d|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo|semana|mes)|hace\b|ayer\b|anteayer\b|\d|un\b|una\b|uno\b|dos\b|tres\b|cuatro\b|cinco\b|seis\b|siete\b|ocho\b|nueve\b|diez\b|medi[oa]\b|kilo|media))/i)
    .map((piece) => piece.trim())
    .filter(Boolean)
  const out: Heard[] = []
  // Una fecha suelta («el 14») vale para el producto que viene después.
  let pendingDate: string | null = null
  for (const piece of pieces) {
    const said = strip(piece.replace(/ y_(medi[oa])/gi, ' y $1'), today)
    if (!said.date && pendingDate) said.date = pendingDate
    pendingDate = null
    const tokens = said.rest.replace(/,/g, '.').split(' ').filter(Boolean)
    let quantity: number | null = null
    let unit: VoiceUnit = 'unidad'
    let optionId: string | null = null
    const rest: string[] = []
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index]
      if (rest.length === 0 && FILLER.test(token)) continue
      const numeric = token.match(/^(\d+(?:\.\d+)?)(kg|g|gr|l|ml)?$/)
      const fraction = token.match(/^(\d+)\/(\d+)$/)
      if (quantity === null && rest.length === 0 && (numeric || fraction || NUMBER_WORDS[token] !== undefined)) {
        quantity = numeric ? Number(numeric[1]) : fraction ? Number(fraction[1]) / Number(fraction[2]) : NUMBER_WORDS[token]
        if (numeric?.[2]) unit = UNIT_WORDS.find(([pattern]) => pattern.test(numeric[2]))?.[1] ?? unit
        // «kilo y medio», «dos y medio»
        if (tokens[index + 1] === 'y' && (tokens[index + 2] === 'medio' || tokens[index + 2] === 'media')) {
          quantity += 0.5
          index += 2
        }
        continue
      }
      const unitWord = rest.length === 0 ? UNIT_WORDS.find(([pattern]) => pattern.test(token)) : undefined
      if (unitWord && unit === 'unidad' && optionId === null) {
        unit = unitWord[1]
        optionId = unitWord[2] === '' ? token : unitWord[2]
        if (quantity === null) quantity = 1
        if (tokens[index + 1] === 'y' && (tokens[index + 2] === 'medio' || tokens[index + 2] === 'media')) {
          quantity += 0.5
          index += 2
        }
        continue
      }
      if (rest.length === 0 && (token === 'de' || token === 'del')) continue
      rest.push(token)
    }
    let name = rest.join(' ').replace(/\b(de|del)$/, '').trim()
    // «costal de arroz de 25 kilos»: el tamaño va al final; ayuda a elegir la presentación («Costal 25 kg»).
    const size = name.match(/\s+de\s+(\d+(?:\.\d+)?)\s*(kilos?|kg|gramos?|g|litros?|l|ml)$/)
    if (size) {
      name = name.slice(0, size.index).trim()
      if (unit === 'presentacion' && optionId) optionId = `${optionId} ${size[1]}`
    }
    if (said.pet && (!name || /\b(comida|alimento|croquetas?)\b/.test(name))) name = 'croquetas'
    // Solo la marca («un costal de Supercat»): el producto es el de esa marca.
    const branded = said.brand ? findBrand(said.brand, live()) : null
    if (branded && (!name || findBrand(name, live()))) name = norm(branded.article.name)
    // Sin letras («el 14», «2026») no es un producto: si traía fecha, pasa al siguiente.
    const leftover = name.replace(/\b(el|la|los|las|y|de|del)\b/g, '').replace(new RegExp(`\\b(${months})\\b`, 'g'), '')
    if (!name || !/[a-zñ]{2}/.test(leftover)) {
      // «el 14» solo: ese día de este mes (o del mes pasado si aún no llega).
      const day = norm(piece).match(/^(?:el|del)?\s*(\d{1,2})$/)
      if (day) {
        const [year, month] = today.split('-').map(Number)
        const thisMonth = `${year}-${pad(month)}-${pad(Number(day[1]))}`
        pendingDate = validDate(thisMonth, today) ?? validDate(shiftDays(`${year}-${pad(month)}-01`, -1).slice(0, 8) + pad(Number(day[1])), today)
      } else if (said.date) pendingDate = said.date
      continue
    }
    const article = matchArticle(name)
    out.push({ heard: piece.replace(/ y_(medi[oa])/gi, ' y $1'), name, articleId: article?.id ?? null, quantity: quantity ?? 1, unit, optionId, boughtAt: said.date, size: said.size, brand: said.brand, price: said.price })
  }
  return out
}

/* ------------------------------ contexto para la IA ------------------------------ */

const shelfLabel = (id: string) => {
  const shelf = shelves.find((entry) => entry.id === id)
  return shelf ? `${shelf.name} (${zoneOfShelf(id)})` : id
}

/** Catálogo compacto que se le da a la IA para elegir ids exactos. */
export function catalogForAI(settings: Record<string, ProductSettings>): string {
  return live()
    .map((article) => {
      const base = article.tracking === 'measure' ? article.unit[0] : `se cuenta en ${article.unit[1]}`
      const buy = article.buy.map((option) => `${option.id}=${option.label}`).join(', ')
      const measures = measuresOf(article, settings[article.id]).map((measure) => `${measure.id}=${measure.label[0]}`).join(', ')
      const brands = (article.brands ?? []).map((brand) => `${brand.name}${brand.current ? ' (la que se compra ahora)' : ' (antes)'}${brand.note ? `, ${brand.note}` : ''}${brand.aliases?.length ? ` dicho «${brand.aliases.join('», «')}»` : ''}`).join('; ')
      return `${article.id} | ${article.name} | ${base} | ${shelfLabel(article.shelfId)} | compra: ${buy}${measures ? ` | medidas: ${measures}` : ''}${brands ? ` | marcas: ${brands}` : ''}`
    })
    .join('\n')
}

/** Tipos y lugares para clasificar productos que no están en el catálogo. */
export function placesForAI(): string {
  const types = productTypes.map((type) => `${type.id}: ${type.name} (${type.example})`).join('\n')
  const places = shelves.map((shelf) => `${shelf.id}: ${shelf.name} — ${zoneOfShelf(shelf.id)}`).join('\n')
  return `TIPOS:\n${types}\n\nLUGARES:\n${places}`
}

/** Normaliza lo que devuelve la IA (o cualquier fuente) a filas `Heard` válidas. */
export function cleanHeard(raw: unknown): Heard[] {
  const list = Array.isArray(raw) ? raw : Array.isArray((raw as { items?: unknown })?.items) ? (raw as { items: unknown[] }).items : []
  const out: Heard[] = []
  for (const entry of list) {
    const data = entry as Record<string, unknown>
    const name = typeof data.name === 'string' ? data.name.trim() : ''
    if (!name) continue
    const unit = VOICE_UNITS.find((value) => value === data.unit) ?? 'unidad'
    const quantity = typeof data.quantity === 'number' && Number.isFinite(data.quantity) && data.quantity > 0 ? data.quantity : 1
    const articleId = typeof data.articleId === 'string' && articleById(data.articleId) ? data.articleId : null
    const text = (key: string) => (typeof data[key] === 'string' && (data[key] as string).trim() ? (data[key] as string).trim() : null)
    const size = typeof data.packageSize === 'number' && Number.isFinite(data.packageSize) && data.packageSize > 0 ? data.packageSize : null
    out.push({ heard: text('heard') ?? name, name, articleId, quantity, unit, optionId: text('optionId'), typeId: text('typeId'), shelfId: text('shelfId'), boughtAt: validDate(text('boughtAt')), size, brand: text('brand'), price: validPrice(data.price) })
  }
  return out
}
