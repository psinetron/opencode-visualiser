import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import { FakeWebSocket, installFakeWebSocket, tempDir, tick } from "./helpers"

import * as host from "../visualizer/ocv-server"
import * as discovery from "../visualizer/discovery"
import plugin from "../index"
import tui from "../tui"

beforeEach(() => {
  installFakeWebSocket()
  spyOn(host, "startServer").mockResolvedValue(5174)
  spyOn(discovery, "discoverServer").mockResolvedValue(5174)
})
afterEach(() => mock.restore())

const eventsSent = () => FakeWebSocket.instances.flatMap((w) => w.sent).filter((m) => m.type === "event").map((m) => m.event)

describe("default export shape", () => {
  test("satisfies the V2 definition contract (object with id + setup)", () => {
    expect(typeof plugin).toBe("object")
    expect(typeof plugin.id).toBe("string")
    expect(plugin.id.length).toBeGreaterThan(0)
    expect(typeof plugin.setup).toBe("function")
  })
  test("exposes the V1 server() entrypoint", () => {
    expect(typeof plugin.server).toBe("function")
  })
})

describe("V2 adapter", () => {
  test.each(["execute.before", "execute.after"])("cleans up when %s registration fails", async (failedHook) => {
    let signal: AbortSignal | undefined
    const failure = new Error("hook failed")
    const setup = plugin.setup({
      location: { directory: tempDir() },
      event: { subscribe(options) {
        signal = options?.signal
        return (async function* () {})()
      } },
      tool: { hook: async (name) => { if (name === failedHook) throw failure } },
    })
    await expect(setup).rejects.toBe(failure)
    expect(signal?.aborted).toBe(true)
    expect(FakeWebSocket.instances[0].closed).toBe(true)
  })

  test("translates events and tool hooks, and cleans up on unload", async () => {
    const hooks: Record<string, (e: any) => void> = {}
    let signal!: AbortSignal
    const queue: any[] = [
      { type: "session.status", data: { status: { type: "busy" } } },
      { type: "session.text.delta", data: {} },
      { type: "session.idle", data: {} },
      { type: "session.execution.failed", data: {} },
    ]
    const ctx = {
      location: { directory: tempDir() },
      event: {
        subscribe: ({ signal: s }: { signal: AbortSignal }) => {
          signal = s
          return (async function* () {
            for (const e of queue) yield e
          })()
        },
      },
      tool: { hook: async (name: string, fn: (e: any) => void) => void (hooks[name] = fn) },
    }

    const cleanup = (await plugin.setup(ctx as any)) as () => void
    await tick()
    hooks["execute.before"]({ tool: "read" })
    hooks["execute.after"]({ tool: "read" })

    expect(eventsSent()).toEqual([
      { type: "session.status", status: { type: "busy" } },
      { type: "session.idle" },
      { type: "session.error", terminal: true },
      { type: "tool.execute.before", tool: "read" },
      { type: "tool.execute.after", tool: "read" },
    ])

    cleanup()
    expect(signal.aborted).toBe(true)
    expect(FakeWebSocket.instances[0].closed).toBe(true)
  })
})

describe("V1 adapter", () => {
  test("unloading and reloading leaves only the new instance connected", async () => {
    const input = { directory: tempDir() } as Parameters<typeof plugin.server>[0]
    const first = await plugin.server(input)
    await first.dispose?.()
    const second = await plugin.server(input)
    await tick()
    expect(FakeWebSocket.instances.map(w => w.closed)).toEqual([true, false])
    await second.dispose?.()
  })

  test("forwards whitelisted events with their properties and tool hooks", async () => {
    const dir = tempDir()
    const hooks: any = await (plugin.server as any)({ directory: dir })
    await tick()

    expect(FakeWebSocket.instances[0].sent[0]).toMatchObject({ type: "register", cwd: dir })

    await hooks.event({ event: { type: "session.status", properties: { sessionID: "s1", status: { type: "busy" } } } })
    await hooks.event({ event: { type: "message.part.updated", properties: {} } }) // not whitelisted
    await hooks["tool.execute.before"]({ tool: "bash" })
    await hooks["tool.execute.after"]({ tool: "bash" })

    expect(eventsSent()).toEqual([
      { type: "session.status", sessionID: "s1", status: { type: "busy" } },
      { type: "tool.execute.before", tool: "bash" },
      { type: "tool.execute.after", tool: "bash" },
    ])
    await hooks.dispose()
  })
})

describe("TUI entrypoint", () => {
  test("V1 registers a palette command without the deprecated command API", async () => {
    const messages: string[] = []
    let run!: () => void
    await tui.tui({
      keymap: { registerLayer({ commands }) {
        expect(commands.map(c => c.slashName)).toEqual(["visualizer"])
        run = commands[0].run
        return () => {}
      } },
      ui: { toast: ({ message }) => { messages.push(message) } },
    })
    await run()
    expect(messages).toEqual(["Visualizer: http://127.0.0.1:5174"])
  })

  test("reports a missing server or invalid port instead of guessing the URL", async () => {
    const lookup = spyOn(discovery, "discoverServer")
    lookup.mockResolvedValueOnce(null).mockRejectedValueOnce(new RangeError("bad port"))
    let run!: () => void
    const variants: unknown[] = []
    await tui.tui({
      keymap: { registerLayer(layer) { run = layer.commands[0].run; return () => {} } },
      ui: { toast: message => { variants.push(message.variant) } },
    })
    await run()
    await run()
    expect(variants).toEqual(["warning", "error"])
  })

  test("satisfies the V2 TUI definition contract (object with id + setup)", () => {
    expect(typeof tui).toBe("object")
    expect(typeof tui.id).toBe("string")
    expect(tui.id.length).toBeGreaterThan(0)
    expect(typeof tui.setup).toBe("function")
  })

  test("V2 setup() registers the /visualizer command and toasts the URL", async () => {
    const messages: string[] = []
    let commands: any[] = []
    const api = {
      keymap: {
        layer: (factory: () => { mode: string; commands: any[] }) => {
          const layer = factory()
          expect(layer.mode).toBe("global")
          commands = layer.commands
        },
      },
      ui: { toast: { show: ({ message }: { message: string }) => void messages.push(message) } },
    }

    await tui.setup(api as any)

    expect(commands[0].palette).toBe(true)
    expect(commands.map((c) => c.slash?.name)).toEqual(["visualizer"])
    await commands[0].run()
    expect(messages).toEqual(["Visualizer: http://127.0.0.1:5174"])
  })

  test("exposes the V1 tui() entrypoint that registers the same command", async () => {
    const messages: string[] = []
    let commands: any[] = []
    const api = {
      command: { register: (cb: () => any[]) => void (commands = cb()) },
      ui: { toast: ({ message }: { message: string }) => void messages.push(message) },
    }

    await (tui as any).tui(api)

    expect(commands.map((c) => c.slash?.name)).toEqual(["visualizer"])
    await commands[0].onSelect()
    expect(messages).toEqual(["Visualizer: http://127.0.0.1:5174"])
  })
})
