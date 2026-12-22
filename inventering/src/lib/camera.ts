import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url'

type Reader = typeof import('zxing-wasm/reader')
let mod: Promise<Reader> | undefined
const load = () => (mod ??= import('zxing-wasm/reader').then((m) => {
  m.prepareZXingModule({ overrides: { locateFile: (p: string, prefix: string) => (p.endsWith('.wasm') ? new URL(wasmUrl, location.href).href : prefix + p) } })
  return m
}).catch((e) => { mod = undefined; throw e }))

export async function readFrame(img: ImageData): Promise<string | null> {
  const m = await load()
  const [r] = await m.readBarcodes(img, { formats: ['EAN13', 'EAN8', 'UPCA', 'UPCE', 'ITF14', 'Code128'], tryHarder: true, maxNumberOfSymbols: 1 })
  return r?.isValid && r.text.trim() ? r.text.trim() : null
}

export const cameraError = (e: unknown) => {
  const n = e instanceof Error ? e.name : ''
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'Appen får inte använda kameran. Tillåt kamera för appen i plattans inställningar och försök igen.'
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'Ingen kamera hittades. Skriv koden för hand eller använd en handskanner.'
  if (n === 'NotReadableError') return 'Kameran används av en annan app. Stäng den och försök igen.'
  return 'Kameran gick inte att starta. Skriv koden för hand eller använd en handskanner.'
}

/** Runs the back camera and reports codes. The same code counts again only after it has left the picture. */
export async function startCamera(video: HTMLVideoElement, onCode: (c: string) => void): Promise<() => void> {
  if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('', 'NotFoundError')
  const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } })
  let on = true
  const stop = () => { on = false; stream.getTracks().forEach((t) => t.stop()); video.srcObject = null }
  try {
    video.srcObject = stream
    await video.play()
    await load()
  } catch (e) { stop(); throw e }
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  let last = '', seen = 0
  const loop = async () => {
    if (!on) return
    if (video.videoWidth) {
      canvas.width = video.videoWidth
      canvas.height = video.videoHeight
      ctx.drawImage(video, 0, 0)
      const code = await readFrame(ctx.getImageData(0, 0, canvas.width, canvas.height)).catch(() => null)
      const now = performance.now()
      if (last && now - seen > 1200) last = ''
      if (code && on) {
        if (code !== last) onCode(code)
        last = code
        seen = now
      }
    }
    setTimeout(loop, 90)
  }
  void loop()
  return stop
}
