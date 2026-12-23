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
    const viz = startVisualizer({ directory: dir, startServer: () => true })
    await tick()
    const ws = FakeWebSocket.instances[0]
    expect(ws.url).toBe("ws://localhost:5173")
    expect(ws.sent[0]).toMatchObject({ type: "register", cwd: dir, skin: resolveSkin(dir) })

    viz.sendEvent("tool.execute.before", { tool: "grep" })
    expect(ws.sent[1]).toMatchObject({ type: "event", instanceId: ws.sent[0].instanceId, event: { type: "tool.execute.before", tool: "grep" } })
    viz.dispose()
  })

  test.each(["busy", "idle"])("only the latest %s state follows registration on a delayed connection", async (status) => {
    const viz = startVisualizer({ directory: tempDir(), startServer: () => true })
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
    const viz = startVisualizer({ directory: tempDir(), startServer: () => true })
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
    expect(FakeWebSocket.instances.length).toBe(1)
    expect(existsSync(join(dir, ".opencode", "ocv-debug.log"))).toBe(true)
    expect(readFileSync(join(dir, ".opencode", "ocv-debug.log"), "utf-8")).toContain("Failed to start server: Error: boom")
    viz.dispose()
  })

  test("dispose closes the socket and prevents reconnects", async () => {
    const viz = startVisualizer({ directory: tempDir(), startServer: () => true })
    await tick()
    const ws = FakeWebSocket.instances[0]
    viz.dispose()
    viz.dispose() // idempotent
    expect(ws.closed).toBe(true)
    await tick(1800) // longer than the 1s reconnect delay + 500ms jitter
    expect(FakeWebSocket.instances.length).toBe(1)
  })

  test("reconnects (and retries leader election) after an unexpected close", async () => {
    let starts = 0
    const viz = startVisualizer({ directory: tempDir(), startServer: () => (++starts, true) })
    await tick()
    viz.sendEvent("session.status", { status: { type: "busy" } })
    FakeWebSocket.instances[0].onerror?.()
    FakeWebSocket.instances[0].onclose?.()
    await tick(1800)
    expect(starts).toBe(2)
    expect(FakeWebSocket.instances.length).toBe(2)
    expect(FakeWebSocket.instances[1].sent[0].type).toBe("register")
    expect(FakeWebSocket.instances[1].sent[1].event.status.type).toBe("busy")
    viz.dispose()
  })
})
