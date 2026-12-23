import { test, expect } from "bun:test"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"

// Exercise the real message handler and animation loop without fetching sprites.
const html = readFileSync(new URL("../visualizer/index.html", import.meta.url), "utf8")
const script = html.split("<script>")[1].split("</script>")[0]
function office(skin: string) {
  let socket!: { onmessage(e: { data: string }): void }
  const scene = runInNewContext(script + "\nconnect(); ({ agents, updateAgent })", {
    document: { getElementById: () => ({ style: {}, getContext: () => ({ scale() {} }) }) },
    devicePixelRatio: 1,
    localStorage: { setItem() {} },
    performance: { now: () => 0 },
    location: { host: "localhost:5173" },
    Image: class {},
    WebSocket: class {
      onmessage!: (e: { data: string }) => void
      constructor() { socket = this }
    },
  })
  const send = (packet: object) => socket.onmessage({ data: JSON.stringify(packet) })
  send({ type: "state.sync", instances: [{ instanceId: "test", skin }] })
  const agent = scene.agents[0]
  return {
    agent,
    event: (type: string, fields = {}) => send({ type: "instance.event", instanceId: "test", event: { type, ...fields } }),
    advance(seconds: number) {
      for (let frame = 0; frame < seconds * 60; frame++) scene.updateAgent(agent, 1 / 60)
    },
  }
}

test.each(["person1", "person2"])("a busy snapshot during spawn stays visible and a terminal error ends work (%s)", (skin) => {
  const officeView = office(skin)
  officeView.event("session.status", { status: { type: "busy" } })
  officeView.advance(12)
  expect(officeView.agent.opacity).toBe(1)
  expect(officeView.agent.state).toBe("working")
  officeView.event("session.error", { terminal: true })
  officeView.advance(3)
  expect(officeView.agent.state).toBe("walking_to_coffee")
})

test("idle cancels work queued while spawning", () => {
  const officeView = office("person1")
  officeView.event("session.status", { status: { type: "busy" } })
  officeView.event("session.idle")
  officeView.advance(12)
  expect(officeView.agent.state).toBe("rest_area")
})
