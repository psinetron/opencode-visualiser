// core.ts — OpenCode-version-agnostic part of the visualizer plugin.
//
// Owns the connection to the visualizer server (WebSocket client, leader election, reconnects),
// skin selection, and debug logging. It knows nothing about the OpenCode plugin API: the V1 and V2
// adapters in index.ts translate their respective hooks/events into `sendEvent()` calls.
import { join } from "path"
import { readFileSync, writeFileSync, mkdirSync, appendFileSync } from "fs"

export const AVAILABLE_SKINS = ["person1", "person2", "person3", "person4", "person5"]

export interface VisualizerOptions {
  /** Project directory; used for `.opencode/viz-skin.json`, `.opencode/ocv-debug.log` and the registered `cwd`. */
  directory: string
  /** Find or start the shared server, preferring the last connection's port on takeover. */
  startServer: (previousPort?: number) => Promise<number>
}

export interface Visualizer {
  /** Sends events immediately and keeps the latest session state across disconnects. */
  sendEvent(eventType: string, payload?: Record<string, unknown>): void
  /** Disconnects and cancels all pending retries/reconnects. Safe to call more than once. */
  dispose(): void
}

export function resolveSkin(directory: string): string {
  const configDir = join(directory, ".opencode")
  const configPath = join(configDir, "viz-skin.json")
  try {
    const data = JSON.parse(readFileSync(configPath, "utf-8"))
    if (data.skin && AVAILABLE_SKINS.includes(data.skin)) return data.skin
  } catch {}
  const skin = AVAILABLE_SKINS[Math.floor(Math.random() * AVAILABLE_SKINS.length)]
  try {
    mkdirSync(configDir, { recursive: true })
    writeFileSync(configPath, JSON.stringify({ skin }))
  } catch {}
  return skin
}

/**
 * Starts the visualizer server (if this instance wins the leader election) and connects to it in the
 * background. Never throws and never blocks the caller: plugin startup must not wait on the network.
 * State is per call, so several instances in one process (e.g. the shared V2 service) do not interfere.
 */
export function startVisualizer({ directory, startServer }: VisualizerOptions): Visualizer {
  const instanceId = `oc-${process.pid}-${Math.random().toString(36).substring(2, 10)}`
  const skin = resolveSkin(directory)
  const logPath = join(directory, ".opencode", "ocv-debug.log")

  let disposed = false
  let socket: WebSocket | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined
  let connectTimeout: ReturnType<typeof setTimeout> | undefined
  let lastState: string | undefined
  let previousPort: number | undefined
  let retries = 0

  const log = (msg: string) => {
    try {
      appendFileSync(logPath, `[${new Date().toISOString()}] ${msg}\n`)
    } catch {}
  }

  // A single retry path covers both failed handshakes and leader changes.
  function retry() {
    if (disposed || reconnectTimer) return
    if (retries >= 5) {
      log("[plugin] Retry limit reached. Check the port range and restart OpenCode.")
      return
    }
    const delay = 1000 * 2 ** retries++ + Math.floor(Math.random() * 500)
    reconnectTimer = setTimeout(connect, delay)
  }

  function disconnect() {
    clearTimeout(connectTimeout)
    const previous = socket
    socket = null
    try { previous?.close() } catch {}
  }

  function send(message: string) {
    if (socket?.readyState !== WebSocket.OPEN) return
    try {
      socket.send(message)
    } catch {
      disconnect()
      retry()
    }
  }

  async function connect() {
    reconnectTimer = undefined
    if (disposed) return
    let port: number
    try {
      port = await startServer(previousPort)
    } catch (e) {
      if (disposed) return
      log(`[plugin] Failed to start server: ${e}`)
      if (!(e instanceof RangeError)) retry()
      return
    }
    if (disposed) return

    let current: WebSocket
    try {
      current = new WebSocket(`ws://127.0.0.1:${port}`)
    } catch {
      retry()
      return
    }

    socket = current
    const onDisconnect = () => {
      if (current !== socket) return
      disconnect()
      retry()
    }
    connectTimeout = setTimeout(onDisconnect, 3000)
    current.onclose = onDisconnect
    current.onerror = onDisconnect
    current.onopen = () => {
      if (current !== socket) return
      clearTimeout(connectTimeout)
      previousPort = port
      retries = 0
      send(JSON.stringify({ type: "register", instanceId, cwd: directory, skin }))
      if (lastState) send(lastState)
      if (socket === current) log(`[plugin] Connected to server on port ${port}`)
    }
  }

  void connect()
  return {
    sendEvent(eventType, payload = {}) {
      if (disposed) return
      const state = eventType === "session.status" || eventType === "session.idle" || eventType === "session.error"
      if (!state && socket?.readyState !== WebSocket.OPEN) return
      const message = JSON.stringify({ type: "event", instanceId, event: { type: eventType, ...payload } })
      // One snapshot per visualizer instead of a backlog of stale transitions or tool payloads.
      if (state) lastState = message
      send(message)
    },
    dispose() {
      disposed = true
      clearTimeout(reconnectTimer)
      lastState = undefined
      disconnect()
    },
  }
}

/**
 * Maps an OpenCode V2 server event to the V1-shaped message the visualizer frontend understands
 * (`session.status` { status }, `session.idle`, `session.error`). Returns undefined for events the
 * frontend does not use.
 */
export function mapV2Event(event: { type: string; data?: { status?: unknown } }): { type: string; payload?: Record<string, unknown> } | undefined {
  switch (event.type) {
    // OpenCode 2.6.7 can emit only execution events for a complete turn.
    case "session.execution.started":
      return { type: "session.status", payload: { status: { type: "busy" } } }
    case "session.status":
      return { type: "session.status", payload: { status: event.data?.status } }
    case "session.execution.succeeded":
    case "session.execution.interrupted":
    case "session.idle":
      return { type: "session.idle" }
    case "session.execution.failed":
      return { type: "session.error", payload: { terminal: true } }
    case "session.step.failed":
      return { type: "session.error" }
    default:
      return undefined
  }
}
