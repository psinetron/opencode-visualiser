import { beforeEach, describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "fs"
import { join } from "path"
import { AVAILABLE_SKINS, mapV2Event, resolveSkin, startVisualizer } from "../core"
import { FakeWebSocket, installFakeWebSocket, tempDir, tick } from "./helpers"

beforeEach(installFakeWebSocket)

describe("mapV2Event", () => {
  test("maps session.status and keeps the status object the frontend reads", () => {
    expect(mapV2Event({ type: "session.status", data: { status: { type: "busy" } } })).toEqual({ type: "session.status", payload: { status: { type: "busy" } } })
  })
  test("maps session.idle", () => {
    expect(mapV2Event({ type: "session.idle" })).toEqual({ type: "session.idle" })
  })
  test("distinguishes a terminal failure from a failed step", () => {
    expect(mapV2Event({ type: "session.execution.failed" })).toEqual({ type: "session.error", payload: { terminal: true } })
    expect(mapV2Event({ type: "session.step.failed" })).toEqual({ type: "session.error" })
  })
  test.each(["succeeded", "interrupted"])("maps a 2.6.7 execution that %s without status events", (result) => {
    expect(mapV2Event({ type: "session.execution.started" })).toEqual({ type: "session.status", payload: { status: { type: "busy" } } })
    expect(mapV2Event({ type: "session.execution." + result })).toEqual({ type: "session.idle" })
  })
  test("ignores events the frontend does not use", () => {
    expect(mapV2Event({ type: "session.text.delta" })).toBeUndefined()
  })
})

describe("resolveSkin", () => {
  test("persists a random skin and reuses it", () => {
    const dir = tempDir()
    const skin = resolveSkin(dir)
    expect(AVAILABLE_SKINS).toContain(skin)
    expect(JSON.parse(readFileSync(join(dir, ".opencode", "viz-skin.json"), "utf-8"))).toEqual({ skin })
    expect(resolveSkin(dir)).toBe(skin)
  })
})

describe("startVisualizer", () => {
  test("registers with directory and skin, then forwards events", async () => {
    const dir = tempDir()
    const viz = startVisualizer({ directory: dir, startServer: async () => 5174 })
    await tick()
    const ws = FakeWebSocket.instances[0]
    expect(ws.url).toBe("ws://127.0.0.1:5174")
    expect(ws.sent[0]).toMatchObject({ type: "register", cwd: dir, skin: resolveSkin(dir) })

    viz.sendEvent("tool.execute.before", { tool: "grep" })
    expect(ws.sent[1]).toMatchObject({ type: "event", instanceId: ws.sent[0].instanceId, event: { type: "tool.execute.before", tool: "grep" } })
    viz.dispose()
  })

  test.each(["busy", "idle"])("only the latest %s state follows registration on a delayed connection", async (status) => {
    const viz = startVisualizer({ directory: tempDir(), startServer: async () => 5174 })
    await Promise.resolve()
    const ws = FakeWebSocket.instances[0]
    viz.sendEvent("session.status", { status: { type: "busy" } })
    viz.sendEvent("tool.execute.before", { tool: "read" })
    if (status === "idle") viz.sendEvent("session.idle")
    expect(ws.sent).toHaveLength(0)
    await tick()
    expect(ws.sent).toHaveLength(2)
    expect(ws.sent[0].type).toBe("register")
    expect(ws.sent[1].event).toEqual(status === "idle" ? { type: "session.idle" } : { type: "session.status", status: { type: "busy" } })
    viz.dispose()
  })

  test("dispose during handshake closes the pending socket and discards its events", async () => {
    const viz = startVisualizer({ directory: tempDir(), startServer: async () => 5174 })
    await Promise.resolve()
    const ws = FakeWebSocket.instances[0]
    viz.sendEvent("session.idle")
    viz.dispose()
    expect(ws.closed).toBe(true)
    await tick()
    expect(ws.sent).toEqual([])
  })

  test("a throwing startServer does not break startup and is logged", async () => {
    const dir = tempDir()
    const viz = startVisualizer({
      directory: dir,
      startServer: () => {
        throw new Error("boom")
      },
    })
    await tick()
    expect(FakeWebSocket.instances.length).toBe(0)
    expect(existsSync(join(dir, ".opencode", "ocv-debug.log"))).toBe(true)
    expect(readFileSync(join(dir, ".opencode", "ocv-debug.log"), "utf-8")).toContain("Failed to start server: Error: boom")
    viz.dispose()
  })

  test("events are buffered during discovery without blocking startup", async () => {
    const port = Promise.withResolvers<number>()
    const viz = startVisualizer({ directory: tempDir(), startServer: () => port.promise })
    viz.sendEvent("session.status", { status: { type: "busy" } })
    viz.sendEvent("session.idle")
    expect(FakeWebSocket.instances).toHaveLength(0)
    port.resolve(6201)
    await tick()
    expect(FakeWebSocket.instances[0].url).toBe("ws://127.0.0.1:6201")
    expect(FakeWebSocket.instances[0].sent.map(m => m.event?.type ?? m.type)).toEqual(["register", "session.idle"])
    viz.dispose()
  })

  test("dispose during discovery never opens a socket", async () => {
    const port = Promise.withResolvers<number>()
    const viz = startVisualizer({ directory: tempDir(), startServer: () => port.promise })
    viz.dispose()
    port.resolve(6200)
    await tick()
    expect(FakeWebSocket.instances).toHaveLength(0)
  })

  test("invalid configuration stops immediately and transient bind failures recover", async () => {
    let invalidCalls = 0, attempts = 0
    const invalid = startVisualizer({ directory: tempDir(), startServer: async () => {
      invalidCalls++
      throw new RangeError("invalid port")
    } })
    const recovering = startVisualizer({ directory: tempDir(), startServer: async () => {
      if (++attempts === 1) throw new Error("ports unavailable")
      return 6202
    } })
    await tick(1800)
    expect(invalidCalls).toBe(1)
    expect(attempts).toBe(2)
    expect(FakeWebSocket.instances.map(ws => ws.url)).toEqual(["ws://127.0.0.1:6202"])
    invalid.dispose()
    recovering.dispose()
  })

  test("dispose closes the socket and prevents reconnects", async () => {
    const viz = startVisualizer({ directory: tempDir(), startServer: async () => 5174 })
    await tick()
    const ws = FakeWebSocket.instances[0]
    viz.dispose()
    viz.dispose() // idempotent
    expect(ws.closed).toBe(true)
    await tick(1800) // longer than the 1s reconnect delay + 500ms jitter
    expect(FakeWebSocket.instances.length).toBe(1)
  })

  test("reconnects (and retries leader election) after an unexpected close", async () => {
    const ports: (number | undefined)[] = []
    const viz = startVisualizer({ directory: tempDir(), startServer: async (previousPort) => {
      ports.push(previousPort)
      return ports.length === 1 ? 5174 : 5175
    } })
    await tick()
    viz.sendEvent("session.status", { status: { type: "busy" } })
    FakeWebSocket.instances[0].onerror?.()
    FakeWebSocket.instances[0].onclose?.()
    await tick(1800)
    expect(ports).toEqual([undefined, 5174])
    expect(FakeWebSocket.instances[1].url).toBe("ws://127.0.0.1:5175")
    expect(FakeWebSocket.instances.length).toBe(2)
    expect(FakeWebSocket.instances[1].sent[0].type).toBe("register")
    expect(FakeWebSocket.instances[1].sent[1].event.status.type).toBe("busy")
    viz.dispose()
  })
})
