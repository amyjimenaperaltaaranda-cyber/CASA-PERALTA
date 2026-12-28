'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

/* Reconocimiento de voz del navegador (Web Speech API). Funciona en Chrome, Edge y Safari recientes;
   en Firefox no existe, y entonces se escribe o se usa el dictado del teclado del celular. */

type Recognition = {
  lang: string
  continuous: boolean
  interimResults: boolean
  start: () => void
  stop: () => void
  abort: () => void
  onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
}
type RecognitionCtor = new () => Recognition

const ctor = (): RecognitionCtor | null => {
  if (typeof window === 'undefined') return null
  const scope = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor }
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null
}

const ERRORS: Record<string, string> = {
  'not-allowed': 'El navegador no tiene permiso para usar el micrófono.',
  'service-not-allowed': 'El navegador no permite el dictado aquí.',
  'no-speech': 'No escuché nada. Acércate al micrófono e inténtalo otra vez.',
  'audio-capture': 'No encontré un micrófono.',
  network: 'El dictado necesita internet.',
}

/** Escucha en español de Perú y va sumando lo que se dice (`onText` recibe solo lo nuevo y ya confirmado). */
export function useSpeech(onText: (text: string) => void) {
  const [supported, setSupported] = useState(false)
  const [listening, setListening] = useState(false)
  const [interim, setInterim] = useState('')
  const [error, setError] = useState<string | null>(null)
  const ref = useRef<Recognition | null>(null)
  const latest = useRef(onText)
  latest.current = onText

  useEffect(() => {
    setSupported(ctor() !== null)
    return () => ref.current?.abort()
  }, [])

  const stop = useCallback(() => ref.current?.stop(), [])

  const start = useCallback(() => {
    const Ctor = ctor()
    if (!Ctor) return
    setError(null)
    const recognition = new Ctor()
    recognition.lang = 'es-PE'
    recognition.continuous = true
    recognition.interimResults = true
    recognition.onresult = (event) => {
      let pending = ''
      for (let index = event.resultIndex; index < event.results.length; index++) {
        const result = event.results[index]
        if (result.isFinal) latest.current(result[0].transcript.trim())
        else pending += result[0].transcript
      }
      setInterim(pending.trim())
    }
    recognition.onerror = (event) => {
      if (event.error !== 'aborted') setError(ERRORS[event.error] ?? 'El dictado se detuvo.')
    }
    recognition.onend = () => {
      setListening(false)
      setInterim('')
    }
    ref.current = recognition
    recognition.start()
    setListening(true)
  }, [])

  return { supported, listening, interim, error, start, stop }
}
