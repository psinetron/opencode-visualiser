import { afterEach, expect, test } from "bun:test"
import { candidatePorts, discoverServer, HEALTH_ID, HEALTH_PATH } from "../visualizer/discovery"
import { reservePorts } from "./ports"

const previous = process.env.OPENCODE_VISUALIZER_PORT
afterEach(() => {
  if (previous === undefined) delete process.env.OPENCODE_VISUALIZER_PORT
  else process.env.OPENCODE_VISUALIZER_PORT = previous
})

test("validates and bounds the candidate range", () => {
  delete process.env.OPENCODE_VISUALIZER_PORT
  expect(candidatePorts()).toEqual(Array.from({ length: 20 }, (_, i) => 5173 + i))
  for (const value of ["0", "65536", "abc", "1.5", ""]) {
    process.env.OPENCODE_VISUALIZER_PORT = value
    expect(() => candidatePorts()).toThrow()
  }
  process.env.OPENCODE_VISUALIZER_PORT = "65535"
  expect(candidatePorts()).toEqual([65535])
})

async function runDiscovery() {
  const child = Bun.spawn([process.execPath, "--eval", 'import {startServer} from "./visualizer/ocv-server.ts"; console.log(await startServer()); process.exit(0)'], {
    env: { ...process.env }, stdout: "pipe", stderr: "pipe",
  })
  const [code, output, error] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
  return { code, output: output.trim(), error }
}

test("all ports occupied fails without connecting to unrelated apps", async () => {
  const range = reservePorts()
  try {
    process.env.OPENCODE_VISUALIZER_PORT = String(range.base)
    const { code, error } = await runDiscovery()
    expect(code).not.toBe(0)
    expect(error).toContain(`No available visualizer port in ${range.base}–${range.base + 19}`)
    expect([...new Set(range.requests)]).toEqual([HEALTH_PATH])
  } finally {
    range.stop()
  }
})

test("fallback and cross-process reuse even with an earlier free port", async () => {
  const range = reservePorts()
  process.env.OPENCODE_VISUALIZER_PORT = String(range.base)
  range.servers[1].stop(true)
  const leader = Bun.spawn([process.execPath, "./visualizer/ocv-server.ts"], { env: { ...process.env }, stdout: "pipe", stderr: "inherit" })
  try {
    const first = await leader.stdout.getReader().read()
    const port = range.base + 1
    expect(new TextDecoder().decode(first.value)).toContain(`Listening on http://127.0.0.1:${port}`)
    expect(await discoverServer()).toBe(port)
    for (const release of [false, true]) {
      if (release) range.servers[0].stop(true)
      const { code, output } = await runDiscovery()
      expect(code).toBe(0)
      expect(output).toBe(String(port))
    }
  } finally {
    leader.kill()
    await leader.exited
    range.stop()
  }
})

test("ignores redirects and unrelated health responses", async () => {
  const site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
    return new URL(req.url).pathname === HEALTH_PATH
      ? Response.redirect(new URL("/other", req.url).href)
      : new Response(HEALTH_ID)
  } })
  try {
    expect(await discoverServer([site.port!])).toBeNull()
  } finally {
    site.stop(true)
  }
})
