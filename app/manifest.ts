import type { MetadataRoute } from 'next'

/** Permite instalar Casa Peralta en el celular («Agregar a pantalla de inicio») y abrirla como app, sin barra del navegador. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Casa Peralta',
    short_name: 'Casa Peralta',
    description: 'Inventario de la casa: despensa, refrigeradora, baño, gatas y compras.',
    lang: 'es-PE',
    start_url: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#14100d',
    theme_color: '#14100d',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' },
    ],
  }
}
