import type { ProductSettings } from './catalog'
import { firebaseConfigured, getFirebaseApp } from './firebase'
import { catalogForAI, cleanHeard, type Heard, localToday, parseLocal, placesForAI, VOICE_UNITS, type VoiceMode } from './voice'

/* IA del dictado: Gemini a través de Firebase AI Logic (Gemini Developer API, sin servidor propio).
   Recibe el texto dictado y devuelve productos con id del catálogo, cantidad y unidad. Si la IA no está
   configurada o falla, se usa el intérprete local (lib/voice.ts) y se avisa por qué. */

/** Modelo económico por defecto; se cambia con NEXT_PUBLIC_GEMINI_MODEL sin tocar código. */
export const GEMINI_MODEL = (process.env.NEXT_PUBLIC_GEMINI_MODEL ?? '').trim() || 'gemini-3.5-flash-lite'
const RECAPTCHA_KEY = (process.env.NEXT_PUBLIC_RECAPTCHA_SITE_KEY ?? '').trim()
const DEBUG_SETTING = (process.env.NEXT_PUBLIC_APPCHECK_DEBUG ?? '').trim().replace(/^["']|["']$/g, '').toLowerCase()
/**
 * Modo de depuración de App Check: en la computadora (localhost) se activa siempre, porque la clave de reCAPTCHA es del
 * dominio publicado y ahí no funciona. En otro dominio solo con NEXT_PUBLIC_APPCHECK_DEBUG=true (no en producción).
 */
const isLocalhost = () => typeof window !== 'undefined' && /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)$/.test(window.location.hostname)
const appCheckDebug = () => ['true', '1', 'si', 'sí', 'yes'].includes(DEBUG_SETTING) || isLocalhost()
/** La IA se usa salvo que se apague con NEXT_PUBLIC_AI_ENABLED=false. */
export const aiEnabled = firebaseConfigured && process.env.NEXT_PUBLIC_AI_ENABLED !== 'false'

let appCheckReady = false
const DEBUG_KEY = 'casa-peralta:appcheck-debug-token'

/**
 * Token de depuración de App Check de ESTE navegador (en localhost o con NEXT_PUBLIC_APPCHECK_DEBUG=true). Lo creamos nosotros y
 * lo guardamos, así el panel puede mostrarlo para registrarlo en Firebase sin buscarlo en la consola.
 */
export function debugToken(): string | null {
  if (typeof window === 'undefined' || !appCheckDebug()) return null
  try {
    let token = window.localStorage.getItem(DEBUG_KEY)
    if (!token) {
      token = crypto.randomUUID()
      window.localStorage.setItem(DEBUG_KEY, token)
    }
    return token
  } catch {
    return null
  }
}

/** App Check: Firebase AI Logic lo exige cuando está activado en la consola (la configuración guiada lo activa). */
async function ensureAppCheck() {
  if (appCheckReady || !RECAPTCHA_KEY) return
  const { initializeAppCheck, ReCaptchaEnterpriseProvider } = await import('firebase/app-check')
  if (appCheckDebug()) (self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN?: string | boolean }).FIREBASE_APPCHECK_DEBUG_TOKEN = debugToken() ?? true
  initializeAppCheck(getFirebaseApp(), { provider: new ReCaptchaEnterpriseProvider(RECAPTCHA_KEY), isTokenAutoRefreshEnabled: true })
  appCheckReady = true
}

const INSTRUCTIONS = `Eres el asistente de inventario de Casa Peralta, una familia de Lima (Perú).
Recibes lo que una persona dictó en voz alta sobre compras o sobre lo que hay en casa, y devuelves UN elemento por cada producto mencionado.

Reglas:
- Usa el "articleId" EXACTO del catálogo cuando el producto exista ahí, aunque lo digan distinto (singular/plural, marca, diminutivo, peruanismos: palta=aguacate, choclo=maíz, camote, ají, sillao=salsa de soya, papel higiénico, lejía, etc.). Si no existe en el catálogo, deja "articleId" vacío y elige "typeId" y "shelfId" de las listas TIPOS y LUGARES.
- "name": el nombre del producto en español, corto y sin cantidades ("tomate", "atún en lata").
- "heard": el fragmento del dictado que corresponde a ese producto, tal como se dijo.
- "quantity": número. "medio" = 0.5, "kilo y medio" = 1.5, "un par" = 2. Si no se dice cantidad, 1.
- "unit": unidad, kg, g, l, ml o docena cuando se dijo esa unidad; "presentacion" cuando se dijo un envase o forma de compra (plancha, bolsa, paquete, caja, lata, botella, frasco, costal, sobre, pack…) y en "optionId" pon el id de la presentación del catálogo que mejor calce (por ejemplo "plancha" o el id de "Costal 25 kg" si dijeron "costal de 25 kilos"); "medida" para medidas de cocina (taza, cucharada) con el id de la medida en "optionId".
- "packageSize": si dijeron el tamaño de UN envase ("costal de 48 kilos", "bolsa de 900 gramos"), ese tamaño en gramos o mililitros (48000, 900). Si coincide con una presentación del catálogo, pon también su id en "optionId"; si no coincide, igual pon "packageSize" y la app registrará el total.
- "boughtAt": si dijeron cuándo se compró ("el 23 de diciembre", "hace dos semanas", "ayer", "el lunes"), la fecha en formato AAAA-MM-DD calculada desde HOY; si no lo dijeron, déjalo vacío. Nunca una fecha futura.
- "brand": la marca si la dijeron ("de la marca Gloria", "Supercat"), escrita como en el catálogo si está en "marcas" (por ejemplo "súper cat" → "Supercat"). La marca no es un producto aparte. Si dicen solo la marca de un producto del catálogo ("un costal de Supercat"), es ese producto.
- "price": lo que se pagó en soles por TODO lo de esa fila, si lo dijeron ("a 60 soles", "costó S/ 60", "60 lucas"). Si dijeron el precio de una unidad y compraron varias, multiplícalo. Si no dijeron precio, déjalo vacío.
- Comida, croquetas o alimento "para los gatos", "para las gatas", "para Monchi y Mandy" o "para los michis" es el producto de croquetas del catálogo.
- No inventes productos que no se mencionaron, no repitas productos y no agregues explicaciones.`

/** Convierte un dictado en productos. Devuelve también si se usó la IA o el intérprete local, y por qué. */
export async function interpretDictation(text: string, mode: VoiceMode, settings: Record<string, ProductSettings>): Promise<{ items: Heard[]; via: 'ia' | 'local'; notice: string | null }> {
  const clean = text.trim()
  if (!clean) return { items: [], via: 'local', notice: null }
  if (!aiEnabled) return { items: parseLocal(clean), via: 'local', notice: firebaseConfigured ? 'La IA está apagada: interpreté el texto con reglas simples. Revisa cada fila.' : null }
  try {
    await ensureAppCheck()
    const { getAI, getGenerativeModel, GoogleAIBackend, Schema } = await import('firebase/ai')
    const ai = getAI(getFirebaseApp(), { backend: new GoogleAIBackend() })
    const item = Schema.object({
      properties: {
        heard: Schema.string(),
        name: Schema.string(),
        articleId: Schema.string(),
        quantity: Schema.number(),
        unit: Schema.enumString({ enum: [...VOICE_UNITS] }),
        optionId: Schema.string(),
        typeId: Schema.string(),
        shelfId: Schema.string(),
        packageSize: Schema.number(),
        boughtAt: Schema.string(),
        brand: Schema.string(),
        price: Schema.number(),
      },
      optionalProperties: ['optionId', 'typeId', 'shelfId', 'packageSize', 'boughtAt', 'brand', 'price'],
    })
    const model = getGenerativeModel(ai, {
      model: GEMINI_MODEL,
      systemInstruction: INSTRUCTIONS,
      generationConfig: { responseMimeType: 'application/json', responseSchema: Schema.object({ properties: { items: Schema.array({ items: item }) } }), temperature: 0.1 },
    })
    const prompt = `CATÁLOGO (id | nombre | unidad | lugar | presentaciones | medidas):\n${catalogForAI(settings)}\n\n${placesForAI()}\n\nCONTEXTO: ${mode === 'inventario' ? 'la persona está diciendo lo que HAY en casa ahora' : 'la persona está diciendo lo que COMPRÓ'}.\n\nHOY: ${localToday()} (${new Date().toLocaleDateString('es-PE', { weekday: 'long' })}).\n\nDICTADO:\n${clean}`
    const result = await model.generateContent(prompt)
    const items = cleanHeard(JSON.parse(result.response.text()))
    if (items.length === 0) return { items: parseLocal(clean), via: 'local', notice: 'La IA no encontró productos; probé con reglas simples. Revisa cada fila.' }
    return { items, via: 'ia', notice: null }
  } catch (error) {
    return { items: parseLocal(clean), via: 'local', notice: `${explain(error)} Usé reglas simples: revisa cada fila.` }
  }
}

/** Mensaje claro para los fallos más comunes de configuración, con el detalle real de Firebase al final. */
function explain(error: unknown): string {
  console.error('[Casa Peralta] La IA falló:', error)
  const code = String((error as { code?: string }).code ?? '')
  const message = String((error as { message?: string }).message ?? error ?? '')
  const detail = message.replace(/\s+/g, ' ').trim().slice(0, 220)
  const reason = (() => {
    if (code.includes('api-not-enabled') || /has not been used|is disabled|SERVICE_DISABLED|not been enabled/i.test(message))
      return 'Falta activar la API de Firebase AI Logic en el proyecto (si recién la activaste, espera unos minutos).'
    if (/API_KEY_SERVICE_BLOCKED|are blocked|blocked/i.test(message))
      return 'La clave de API de la app no tiene permiso para usar la IA. En Google Cloud → APIs y servicios → Credenciales → «Browser key», agrega «Firebase AI Logic API» a las APIs permitidas.'
    if (/referer|referrer|API key not valid|API_KEY_INVALID/i.test(message))
      return 'La clave de API rechazó este sitio: revisa las restricciones de sitios web de la «Browser key» en Google Cloud.'
    if (/app.?check|attestation|recaptcha/i.test(message)) {
      if (!RECAPTCHA_KEY) return 'Firebase exige App Check para la IA: falta NEXT_PUBLIC_RECAPTCHA_SITE_KEY en .env.local (y reiniciar npm run dev).'
      const token = debugToken()
      if (token) return `Firebase aún no reconoce este navegador. En Firebase → App Check → Apps → ⋮ de Casa_Peralta → Administrar tokens de depuración, agrega este token: ${token} — y vuelve a tocar «Ordenar».`
      return 'Firebase rechazó la llamada por App Check: revisa que la clave de reCAPTCHA esté registrada en App Check y que el dominio de la página esté en la clave (en la computadora se usa el token de depuración que aparece aquí).'
    }
    if (/model/i.test(message) && /not.?found|404|not supported|unsupported/i.test(message)) return `El modelo «${GEMINI_MODEL}» no está disponible (cámbialo en NEXT_PUBLIC_GEMINI_MODEL).`
    if (/quota|429|rate|RESOURCE_EXHAUSTED/i.test(message)) return 'Se alcanzó el límite de uso de la IA por ahora.'
    if (/failed to fetch|network|offline/i.test(message)) return 'No hay conexión con la IA.'
    return 'La IA no respondió.'
  })()
  return detail ? `${reason} (Detalle: ${detail})` : reason
}
