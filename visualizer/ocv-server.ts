// ocv-server.ts — WebSocket server for OpenCode Visualizer
// Can run standalone (bun ocv-server.ts) or be imported in-process
import { join } from "path"
import { existsSync } from "fs"
import { platform } from "os"

import { candidatePorts, discoverServer, HEALTH_ID, HEALTH_PATH, visualizerUrl } from "./discovery"

interface PluginClient {
  instanceId: string
  ws: Bun.ServerWebSocket<undefined>
  cwd: string
  skin: string
  state?: Record<string, unknown>
  connectedAt: number
}

interface FrontendClient {
  ws: Bun.ServerWebSocket<undefined>
}

const pluginClients = new Map<string, PluginClient>()
const frontendClients = new Set<FrontendClient>()

function broadcast(data: Record<string, unknown>) {
  const msg = JSON.stringify(data)
  for (const client of frontendClients) {
    if (client.ws.readyState === WebSocket.OPEN) {
      try { client.ws.send(msg) } catch {}
    }
  }
}

function trySpawn(cmd: string[], label: string): boolean {
  try {
    const proc = Bun.spawn(cmd, { stdio: ["ignore", "ignore", "ignore"] })
    serverLog(`[ocv-server] Browser launched via ${label} (PID=${proc.pid})`)
    return true
  } catch (e) {
    serverLog(`[ocv-server] Failed to launch browser via ${label}: ${e}`)
    return false
  }
}

let browserLaunched = false

function openBrowser(port: number) {
  if (browserLaunched) return
  browserLaunched = true
  const url = visualizerUrl(port)
  const os = platform()

  setTimeout(() => {
    if (pluginClients.size === 0) {
      browserLaunched = false
      return
    }
    if (frontendClients.size > 0) {
      serverLog("[ocv-server] Frontend already connected, skipping browser launch")
      return
    }
    serverLog(`[ocv-server] Attempting to open browser on ${os}...`)

    if (os === "darwin") {
      const launched =
        trySpawn(["open", "-n", "-a", "Google Chrome", "--args", `--app=${url}`, "--window-size=1024,768"], "Google Chrome") ||
        trySpawn(["open", "-n", "-a", "Chromium", "--args", `--app=${url}`, "--window-size=1024,768"], "Chromium") ||
        trySpawn(["open", url], "default browser")
      if (!launched) serverLog("[ocv-server] Could not open any browser. Open manually: " + url)
    } else if (os === "win32") {
      const launched =
        trySpawn(["cmd.exe", "/c", "start", "chrome", `--app=${url}`, "--window-size=1024,768"], "chrome") ||
        trySpawn(["cmd.exe", "/c", "start", "", url], "default browser")
      if (!launched) serverLog("[ocv-server] Could not open any browser. Open manually: " + url)
    } else {
      const launched =
        trySpawn(["google-chrome", `--app=${url}`, "--window-size=1024,768"], "google-chrome") ||
        trySpawn(["chromium-browser", `--app=${url}`, "--window-size=1024,768"], "chromium-browser") ||
        trySpawn(["xdg-open", url], "xdg-open")
      if (!launched) serverLog("[ocv-server] Could not open any browser. Open manually: " + url)
    }
  }, 3000)
}

let shutdownTimer: ReturnType<typeof setTimeout> | null = null
let server: Bun.Server<undefined> | null = null

function resetShutdownTimer() {
  if (shutdownTimer) clearTimeout(shutdownTimer)
  shutdownTimer = setTimeout(() => {
    if (pluginClients.size === 0 && frontendClients.size === 0) {
      server?.stop()
      // Clear the reference so startServer() can re-bind on a later call
      // (e.g. when a surviving instance takes over as the leader).
      server = null
      browserLaunched = false
      // Only exit if running standalone, not in-process
      if (isStandalone) process.exit(0)
    }
  }, 300_000)
}

const VISUALIZER_DIR = join(import.meta.dir)

let starting: Promise<number> | null = null

export function startServer(previousPort?: number): Promise<number> {
  if (server) return Promise.resolve(server.port!)
  if (!starting) starting = startServerOnce(previousPort).finally(() => { starting = null })
  return starting
}

async function startServerOnce(previousPort?: number): Promise<number> {
  const ports = candidatePorts()
  const existing = await discoverServer(ports)
  if (existing !== null) return existing

  // Keep the open browser connected after a leader change, even if a lower port is now free.
  const order = previousPort !== undefined && ports.includes(previousPort)
    ? [previousPort, ...ports.filter(port => port !== previousPort)]
    : ports
  for (const port of order) {
    try {
      server = listen(port)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error
      // Another process may have won this port between discovery and bind.
      if (await discoverServer([port]) !== null) return port
      continue
    }
    // Setup can be cancelled before the first WebSocket registers.
    if (!isStandalone) resetShutdownTimer()
    serverLog(`[ocv-server] Listening on ${visualizerUrl(port)}`)
    return port
  }
  throw new Error(`No available visualizer port in ${ports[0]}–${ports.at(-1)}`)
}

function listen(port: number) {
  return Bun.serve<undefined>({
    port,
    hostname: "127.0.0.1",
    fetch(req, host) {
      const url = new URL(req.url)
      if (url.pathname === HEALTH_PATH) return new Response(HEALTH_ID, { headers: { "Cache-Control": "no-store" } })
      if (host.upgrade(req)) return
      try {
        const pathname = url.pathname === "/" ? "/index.html" : url.pathname
        const filePath = join(VISUALIZER_DIR, pathname)
        if (existsSync(filePath)) {
          return new Response(Bun.file(filePath), {
            headers: { "Cache-Control": "no-store, no-cache, must-revalidate" },
          })
        }
        return new Response("Not found", { status: 404 })
      } catch {
        return new Response("<h1>Server error</h1>", {
          headers: { "Content-Type": "text/html" },
          status: 500,
        })
      }
    },
    websocket: {
      open(_ws) {},
      message(ws, message) {
        let data: Record<string, unknown>
        try { data = JSON.parse(message as string) } catch { return }

        switch (data.type) {
          case "register": {
            const id = data.instanceId as string
            pluginClients.set(id, {
              instanceId: id,
              ws,
              cwd: (data.cwd as string) || "",
              skin: (data.skin as string) || "",
              connectedAt: Date.now(),
            })
            broadcast({ type: "instance.added", instanceId: id, cwd: data.cwd, skin: data.skin })
            ws.send(JSON.stringify({ type: "registered" }))
            openBrowser(port)
            resetShutdownTimer()
            break
          }
          case "frontend.register": {
            frontendClients.add({ ws })
            const instances = [...pluginClients.values()].map((c) => ({
              instanceId: c.instanceId,
              cwd: c.cwd,
              skin: c.skin,
            }))
            ws.send(JSON.stringify({ type: "state.sync", instances }))
            // Browser startup and sprite loading can finish after the first busy event.
            for (const { instanceId, state } of pluginClients.values()) {
              if (state) ws.send(JSON.stringify({ type: "instance.event", instanceId, event: state }))
            }
            break
          }
          case "event": {
            const client = pluginClients.get(data.instanceId as string)
            if (!client || client.ws !== ws) return
            const event = data.event as Record<string, unknown>
            if (event?.type === "session.status" || event?.type === "session.idle" || event?.type === "session.error") {
              client.state = event
            }
            broadcast({ type: "instance.event", instanceId: client.instanceId, event })
            break
          }
        }
      },
      close(ws) {
        for (const [id, client] of pluginClients) {
          if (client.ws === ws) {
            pluginClients.delete(id)
            broadcast({ type: "instance.removed", instanceId: id })
            break
          }
        }
        for (const client of frontendClients) {
          if (client.ws === ws) {
            frontendClients.delete(client)
            break
          }
        }
        resetShutdownTimer()
      },
    },
  })
}

// Detect if running standalone (bun ocv-server.ts) vs imported
const isStandalone = import.meta.main === true

function serverLog(msg: string) {
  if (isStandalone) console.log(msg)
}

if (isStandalone) {
  startServer().then(port => {
    if (!server) serverLog(`[ocv-server] Reusing ${visualizerUrl(port)}`)
  }).catch((error) => {
    console.error(`[ocv-server] ${error}`)
    process.exitCode = 1
  })
}
