"use client"

import { useState, useTransition } from "react"
import * as tus from "tus-js-client"
import { useRouter } from "next/navigation"
import Image from "next/image"
import PhotoSlotManager from "@/app/components/PhotoSlotManager"

const VIDEO_LIMIT = 4

type SanityPhoto = { _key: string; asset: { _ref: string }; photoCategory?: string }
type SanityVideo = { _key: string; url: string; title?: string }

type Props = {
  sanityId: string
  photos: SanityPhoto[]
  videos: SanityVideo[]
}

function youtubeId(url: string) {
  const m = url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|v\/))([^&\n?#]+)/)
  return m ? m[1] : null
}

function getThumbnail(url: string) {
  const ytId = youtubeId(url)
  return ytId ? `https://img.youtube.com/vi/${ytId}/hqdefault.jpg` : null
}

function CountBadge({ count, limit }: { count: number; limit: number }) {
  const full = count >= limit
  return (
    <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
      full ? "bg-red-50 text-red-600" : "bg-zinc-100 text-zinc-500"
    }`}>
      {count} / {limit}
    </span>
  )
}

export default function ArtistMediaManager({ sanityId, photos, videos }: Props) {
  const router = useRouter()
  const [, startTransition] = useTransition()

  // Estado local como fuente de verdad — no se sincroniza desde props
  // para evitar race conditions con router.refresh()
  const [localVideos, setLocalVideos] = useState<SanityVideo[]>(videos)

  const [addingVideo, setAddingVideo] = useState(false)
  const [videoUrl,    setVideoUrl]    = useState("")
  const [videoTitle,  setVideoTitle]  = useState("")
  const [uploadMode, setUploadMode] = useState<"url" | "file">("url")
  const [fileUploading, setFileUploading] = useState(false)
  const [fileUploadProgress, setFileUploadProgress] = useState(0)
  const [fileUploadStage, setFileUploadStage] = useState<"idle" | "preparing" | "uploading">("idle")
  const [fileUploadError, setFileUploadError] = useState<string | null>(null)
  const [error,       setError]       = useState<string | null>(null)

  const refresh = () => startTransition(() => router.refresh())

  /* ── VIDEOS ── */

  async function handleFileUpload(file: File) {
    if (!file) return
    setFileUploading(true)
    setFileUploadError(null)
    setFileUploadProgress(0)
    setFileUploadStage("preparing")
    try {
      // Step 1: Get TUS URL from Cloudflare
      const initRes = await fetch("/api/artist/video/cloudflare-upload-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileName: file.name, fileSize: file.size }),
      })
      const initData = await initRes.json()
      if (!initRes.ok) throw new Error(initData.error ?? "Error al iniciar subida")

      const { uid, uploadURL } = initData
      setFileUploadStage("uploading")

      // Step 2: TUS upload
      await new Promise<void>((resolve, reject) => {
        const upload = new tus.Upload(file, {
          uploadUrl: uploadURL,
          chunkSize: 50 * 1024 * 1024,
          retryDelays: [0, 3000, 6000],
          onProgress(bytesSent, bytesTotal) {
            setFileUploadProgress(Math.round((bytesSent / bytesTotal) * 100))
          },
          onSuccess() { resolve() },
          onError(err) { reject(err) },
        })
        upload.start()
      })

      // Step 3: Save to Sanity via admin API
      const streamUrl = `https://watch.cloudflarestream.com/${uid}`
      const addRes = await fetch("/api/admin/artists/videos/add", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sanityId, url: streamUrl, title: videoTitle.trim() || file.name }),
      })
      const addData = await addRes.json()
      if (!addRes.ok) throw new Error(addData.error ?? "Error al guardar video")
      setLocalVideos(prev => [...prev, addData.video])
      setVideoTitle("")
      setFileUploadStage("idle")
    } catch (err: any) {
      setFileUploadError(err.message ?? "Error al subir el video")
      setFileUploadStage("idle")
    } finally {
      setFileUploading(false)
      setFileUploadProgress(0)
    }
  }

  async function handleVideoAdd() {
    const url = videoUrl.trim()
    if (!url) return

    setAddingVideo(true)
    setError(null)

    const res = await fetch("/api/admin/artists/videos/add", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sanityId, url, title: videoTitle.trim() }),
    })
    setAddingVideo(false)

    if (!res.ok) {
      const d = await res.json()
      setError(d.error ?? "Error al agregar el video")
      return
    }

    const { video } = await res.json()
    setLocalVideos(prev => [...prev, video])
    setVideoUrl("")
    setVideoTitle("")
    refresh()
  }

  async function handleVideoDelete(videoKey: string) {
    const previous = localVideos
    setLocalVideos(prev => prev.filter(v => v._key !== videoKey))
    setError(null)

    const res = await fetch("/api/admin/artists/videos/delete", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sanityId, videoKey }),
    })

    if (!res.ok) {
      const d = await res.json()
      setError(d.error ?? "Error al eliminar el video")
      setLocalVideos(previous)
      return
    }
    refresh()
  }

  const atVideoLimit = localVideos.length >= VIDEO_LIMIT

  return (
    <div className="bg-white rounded-xl border border-zinc-200 p-6 space-y-8">

      {error && (
        <div className="px-4 py-3 rounded-lg text-sm bg-red-50 text-red-700 border border-red-200">
          {error}
        </div>
      )}

      {/* ────── FOTOS ────── */}
      <section>
        <h3 className="font-heading text-xl text-zinc-900 mb-4">Fotos</h3>
        <PhotoSlotManager sanityId={sanityId} photos={photos} isAdmin />
      </section>

      {/* ────── VIDEOS ────── */}
      <section>
        <div className="flex items-center gap-3 mb-4">
          <h3 className="font-heading text-xl text-zinc-900">Videos</h3>
          <CountBadge count={localVideos.length} limit={VIDEO_LIMIT} />
        </div>

        {localVideos.length > 0 && (
          <ul className="space-y-3 mb-6">
            {localVideos.map((video) => {
              const thumb = getThumbnail(video.url)
              return (
                <li
                  key={video._key}
                  className="flex items-center gap-3 p-3 border border-zinc-100 rounded-lg"
                >
                  {thumb ? (
                    <Image
                      src={thumb}
                      alt={video.title ?? "Video"}
                      width={96}
                      height={60}
                      className="rounded shrink-0 object-cover"
                    />
                  ) : (
                    <div className="w-24 h-[60px] bg-zinc-100 rounded shrink-0 flex items-center justify-center text-zinc-400 text-xl">
                      ▶
                    </div>
                  )}

                  <div className="flex-1 min-w-0">
                    {video.title && (
                      <p className="text-sm font-medium text-zinc-700 truncate">{video.title}</p>
                    )}
                    <p className="text-xs text-zinc-400 truncate">{video.url}</p>
                  </div>

                  <button
                    onClick={() => handleVideoDelete(video._key)}
                    className="shrink-0 px-2.5 py-1.5 text-xs font-medium border border-red-200 text-red-600 rounded-lg hover:bg-red-50 transition-colors"
                  >
                    Eliminar
                  </button>
                </li>
              )
            })}
          </ul>
        )}

        {atVideoLimit ? (
          <div className="py-4 border-2 border-dashed border-zinc-200 rounded-lg text-center text-sm text-zinc-400">
            Límite de {VIDEO_LIMIT} videos alcanzado.
          </div>
        ) : (
          <div className="border border-zinc-200 rounded-lg p-4 space-y-3">
            <p className="text-xs font-medium text-zinc-400 uppercase tracking-wide">
              Agregar video
            </p>

            {/* Tabs URL / Archivo */}
            <div className="flex gap-2 border-b border-zinc-200 pb-2">
              <button
                type="button"
                onClick={() => setUploadMode("url")}
                className={`text-xs font-medium px-3 py-1 rounded transition-colors ${uploadMode === "url" ? "bg-primary text-white" : "text-zinc-500 hover:text-zinc-700"}`}
              >
                Por enlace
              </button>
              <button
                type="button"
                onClick={() => setUploadMode("file")}
                className={`text-xs font-medium px-3 py-1 rounded transition-colors ${uploadMode === "file" ? "bg-primary text-white" : "text-zinc-500 hover:text-zinc-700"}`}
              >
                Subir archivo
              </button>
            </div>

            {uploadMode === "url" ? (
              <>
                <input
                  type="url"
                  placeholder="https://www.youtube.com/watch?v=..."
                  value={videoUrl}
                  onChange={(e) => setVideoUrl(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleVideoAdd()}
                  className="w-full px-3 py-2 border border-zinc-200 rounded-lg text-sm focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary"
                />
                <input
                  type="text"
                  placeholder="Título (opcional)"
                  value={videoTitle}
                  onChange={(e) => setVideoTitle(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleVideoAdd()}
                  className="w-full px-3 py-2 border border-zinc-200 rounded-lg text-sm focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary"
                />
                <button
                  onClick={handleVideoAdd}
                  disabled={!videoUrl.trim() || addingVideo}
                  className="px-4 py-2 text-sm font-medium bg-primary text-white rounded-lg hover:bg-red-700 transition-colors disabled:opacity-40"
                >
                  {addingVideo ? "Agregando…" : "Agregar video"}
                </button>
              </>
            ) : (
              <>
                <p className="text-xs text-zinc-400">mp4, mov, avi, webm · máx. 2 GB · subida directa a Cloudflare Stream</p>
                <input
                  type="text"
                  placeholder="Título (opcional)"
                  value={videoTitle}
                  onChange={(e) => setVideoTitle(e.target.value)}
                  className="w-full px-3 py-2 border border-zinc-200 rounded-lg text-sm focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary"
                />
                {!fileUploading && (
                  <input
                    type="file"
                    accept="video/mp4,video/quicktime,video/x-msvideo,video/webm"
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFileUpload(f) }}
                    className="text-sm text-zinc-600 file:mr-3 file:py-1.5 file:px-3 file:rounded file:border-0 file:text-xs file:font-medium file:bg-zinc-100 file:text-zinc-700 hover:file:bg-zinc-200"
                  />
                )}
                {fileUploading && (
                  <div className="space-y-2">
                    <p className="text-xs text-zinc-500">
                      {fileUploadStage === "preparing" && "Preparando subida..."}
                      {fileUploadStage === "uploading" && `Subiendo... ${fileUploadProgress}%`}
                    </p>
                    {fileUploadStage === "uploading" && (
                      <div className="w-full bg-zinc-200 rounded-full h-1.5">
                        <div className="bg-primary h-1.5 rounded-full transition-all duration-300" style={{ width: `${fileUploadProgress}%` }} />
                      </div>
                    )}
                  </div>
                )}
                {fileUploadError && <p className="text-xs text-red-600">{fileUploadError}</p>}
              </>
            )}
          </div>
        )}
      </section>
    </div>
  )
}
