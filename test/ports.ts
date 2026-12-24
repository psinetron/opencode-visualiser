import { PORT_COUNT } from "../visualizer/discovery"

// Reserve a private test range so discovery never joins a developer's office.
export function reservePorts() {
  for (let attempt = 0; attempt < 20; attempt++) {
    const base = 20000 + Math.floor(Math.random() * 20000)
    const servers: Bun.Server<undefined>[] = []
    const requests: string[] = []
    try {
      for (let i = 0; i < PORT_COUNT; i++) {
        servers.push(Bun.serve<undefined>({
          hostname: "127.0.0.1",
          port: base + i,
          fetch(req) {
            requests.push(new URL(req.url).pathname)
            return new Response("unrelated")
          },
        }))
      }
      return { base, servers, requests, stop: () => servers.forEach(s => s.stop(true)) }
    } catch (error) {
      servers.forEach(s => s.stop(true))
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error
    }
  }
  throw new Error("Cannot reserve a free port range for testing")
}
