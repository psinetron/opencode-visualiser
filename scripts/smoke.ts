// Runs in a separate process from bun test so the real server and WebSocket are used.
import { reservePorts } from "../test/ports"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { execFileSync } from "node:child_process"

const root = mkdtempSync(join(tmpdir(), "ocv-smoke-"))
const pkg = join(root, "package")
interface ServerMessage {
  type: string
  instanceId?: string
  cwd?: string
  instances?: { instanceId: string }[]
  event?: { type: string; status?: { type: string } }
}
const messages: ServerMessage[] = []
let frontend: WebSocket | undefined
const range = reservePorts()
const port = range.base + 1
process.env.OPENCODE_VISUALIZER_PORT = String(range.base)
const leaders: ReturnType<typeof Bun.spawn>[] = []

async function until(ready: () => boolean, description: string) {
  const end = Date.now() + 5000
  while (!ready()) {
    if (Date.now() > end) throw new Error("Timeout waiting for " + description)
    await Bun.sleep(25)
  }
}

async function connect() {
  messages.length = 0
  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  frontend = ws
  ws.onopen = () => ws.send(JSON.stringify({ type: "frontend.register" }))
  ws.onmessage = ({ data }) => messages.push(JSON.parse(data))
  await until(() => messages[0]?.type === "state.sync", "state sync")
}

async function smoke() {
  const archive = execFileSync("npm", ["pack", "--ignore-scripts", "--silent", "--pack-destination", root], { encoding: "utf8" }).trim()
  execFileSync("tar", ["-xzf", join(root, archive), "-C", root])
  const meta = await Bun.file(join(pkg, "package.json")).json()
  const load = (file: string) => import(pathToFileURL(join(pkg, file)).href)
  const server = (await load(meta.exports["./server"])).default
  const tui = (await load(meta.exports["./tui"])).default
  assert.equal(server.id, tui.id)
  for (const fn of [server.setup, server.server, tui.setup, tui.tui]) assert.equal(typeof fn, "function")

  // Both processes should agree on a single leader despite a busy starting port.
  range.servers[1].stop(true)
  range.servers[2].stop(true)
  const launches = await Promise.all([0, 1].map(async () => {
    const child = Bun.spawn([process.execPath, join(pkg, "visualizer/ocv-server.ts")], { env: { ...process.env }, stdout: "pipe", stderr: "inherit" })
    leaders.push(child)
    const first = await child.stdout.getReader().read()
    return { child, message: new TextDecoder().decode(first.value).trim() }
  }))
  const url = `http://127.0.0.1:${port}`
  const owner = launches.find(l => l.message.endsWith("Listening on " + url))?.child
  const follower = launches.find(l => l.message.endsWith("Reusing " + url))?.child
  assert.ok(owner && follower, launches.map(l => l.message).join(", "))
  assert.equal(await follower.exited, 0)
  range.servers[0].stop(true)
  await connect()
  assert.equal(messages[0].instances?.length, 0)
  const projects = ["a", "b"].map(name => {
    const directory = join(root, name)
    mkdirSync(directory)
    return { directory }
  })
  const a = await server.server(projects[0])
  const b = await server.server(projects[1])
  try {
    await until(() => messages.filter(m => m.type === "instance.added").length === 2, "both clients")
    const id = messages.find(m => m.cwd === projects[0].directory)?.instanceId
    assert.ok(id)
    await a.event({ event: { type: "session.status", properties: { status: { type: "busy" } } } })
    await until(() => messages.some(m => m.instanceId === id && m.event?.status?.type === "busy"), "busy")
    await b.dispose()
    await until(() => messages.some(m => m.type === "instance.removed" && m.instanceId !== id), "unload")

    frontend?.close()
    owner.kill()
    await owner.exited
    // Allow the remaining client to elect itself. The UI reconnects after registration.
    const log = join(projects[0].directory, ".opencode/ocv-debug.log")
    await until(() => readFileSync(log, "utf8").match(/Connected to server/g)?.length === 2, "leader election")
    await connect()
    await until(() => messages.some(m => m.instanceId === id && m.event?.status?.type === "busy"), "state after failover")
    assert.deepEqual(messages[0].instances?.map(m => m.instanceId), [id])
    await a.event({ event: { type: "session.idle", properties: {} } })
    await until(() => messages.some(m => m.event?.type === "session.idle"), "idle")
    const html = await fetch(`http://127.0.0.1:${port}/`)
    assert.ok(html.ok && (await html.text()).includes('<canvas id="canvas"'))
    await a.dispose()
    await until(() => messages.some(m => m.type === "instance.removed" && m.instanceId === id), "last unload")
  } finally {
    await a.dispose()
    await b.dispose()
  }
  console.log("Packed plugin passed registration, event, unload, leader failover and late UI checks.")
}

try {
  await smoke()
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  frontend?.close()
  for (const leader of leaders) {
    if (leader.exitCode === null && !leader.killed) leader.kill()
    await leader.exited
  }
  range.stop()
  rmSync(root, { recursive: true, force: true })
}
// The in-process leader otherwise stays alive for the five-minute idle timeout.
process.exit(process.exitCode ?? 0)
