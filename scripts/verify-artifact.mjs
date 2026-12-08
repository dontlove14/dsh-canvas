import { createHash, randomUUID } from 'node:crypto'
import { readdir, readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { verifyImgFxSource } from './img-fx-source.mjs'
import { agentSkillIdentity } from './agent-skills.mjs'
import { Context } from '@deepseek-ai/cordis'
import { createScope, scopeOf } from '@deepseek-ai/dsh-scope'
import { SkillRegistry } from '@deepseek-ai/dsh-skill'
import { ToolRuntime, assertObjectJsonSchema } from '@deepseek-ai/dsh-tools'

const root = fileURLToPath(new URL('..', import.meta.url))
process.chdir(root)
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
async function files(directory, optional = false) {
  const result = []
  const entries = await readdir(directory, { withFileTypes: true }).catch((error) => {
    if (optional && error.code === 'ENOENT') return []
    throw error
  })
  for (const item of entries) {
    const path = join(directory, item.name)
    if (item.isDirectory()) result.push(...await files(path))
    else result.push(path)
  }
  return result.sort()
}
async function hashes(paths) { return Object.fromEntries(await Promise.all(paths.map(async (path) => [path, digest(await readFile(path))]))) }
const pkg = JSON.parse(await readFile('package.json', 'utf8'))
const presetPatch = await readFile('cordis.patch.yml', 'utf8')
const presets = presetPatch.split(/    - id: preset-/).slice(1)
assert.equal(presets.length, 8, 'Expected root and seven child presets')
for (const preset of presets) {
  assert.equal(preset.match(/name: '@deepseek-ai\/dsh-compaction-basic'/g)?.length, 1, 'Preset compaction engine missing')
  assert(preset.includes('isolate:\n              compaction: true'), 'Preset compaction must stay isolated')
}
const agentSkills = await agentSkillIdentity('lib/agent-skills', pkg.version)
assert.deepEqual(agentSkills, JSON.parse(await readFile('lib/agent-skills/manifest.json', 'utf8')), 'Packaged skill identity changed')
assert.deepEqual(await agentSkillIdentity('src/host/agent/skills', pkg.version), agentSkills, 'Source/packaged skills differ')
const canvasApiSkills = await agentSkillIdentity('lib/canvas-api-skills', pkg.version, 1)
assert.deepEqual(canvasApiSkills, JSON.parse(await readFile('lib/canvas-api-skills/manifest.json', 'utf8')), 'Public skill manifest changed')
assert.deepEqual(await agentSkillIdentity('src/host/canvasApi/skills', pkg.version, 1), canvasApiSkills, 'Public source/packaged skill differs')
const checkDir = process.env.CANVAS_ARTIFACT_CHECK_DIR ?? join(tmpdir(), `${pkg.name}-artifact-${pkg.version}`)
const sourceOnly = process.env.CANVAS_ARTIFACT_SOURCE_ONLY === '1'
await mkdir(checkDir, { recursive: true })
const lib = await hashes(await files('lib'))
const clientSource = await readFile('lib/client.js', 'utf8')
const imgFxSource = await verifyImgFxSource(new URL('../lib/vendor/img-fx/', import.meta.url))
assert(clientSource.includes('IMGFX_PASS') && clientSource.includes('const int u_effect = '), 'Client must bundle img-fx per-effect/two-pass fixes')
assert(!/\brequire\(["']img-fx["']\)/.test(clientSource), 'Client must not load the old registry img-fx')
assert(clientSource.includes('data-dc-plugin-version') && clientSource.includes(JSON.stringify(pkg.version)), 'Project header must display the packaged plugin version')
for (const name of ['lib/index.js', 'lib/client.js', 'lib/agent-preset.js', 'lib/canvas-api-preset.js', 'lib/types/host/canvasApi/preset.d.ts', 'lib/worker.mjs', 'lib/schema.sql', 'lib/review-worker.mjs',
  'lib/review-schema.sql', 'lib/vendor/volcengine-signer.cjs', 'lib/volcengine-signer-LICENSE', 'lib/volcengine-signer-source.json']) assert(lib[name], `missing ${name}`)
if (process.argv[2] === 'record') {
  await writeFile(join(checkDir, 'lib-first.json'), JSON.stringify(lib, null, 2))
  console.log(`Recorded ${Object.keys(lib).length} built files`)
} else {
  assert.deepEqual(lib, JSON.parse(await readFile(join(checkDir, 'lib-first.json'), 'utf8')), 'Build output changed')
  const skillScope = createScope(new Context(), {}), skillCtx = skillScope.ctx
  try {
    skillCtx.reflect.provide('systemPrompt', { section: () => () => {}, tools: () => () => {} })
    new SkillRegistry(skillCtx)
    new ToolRuntime(skillCtx)
    const mounted = { id: randomUUID(), scope: scopeOf(skillCtx), active: true, catalog: false, tools: new Map() }
    skillCtx.reflect.provide('canvasOperators', { mount: () => mounted, unmount: () => {}, userTurn: () => {},
      actor: () => ({}), call: async () => ({ ok: true, apiVersion: '1.0', data: { compiled: true } }) })
    const publicPreset = await import('../lib/canvas-api-preset.js')
    publicPreset.apply(skillCtx)
    assert.equal(mounted.tools.size, 9, 'Public adapter must mount nine local tools')
    assert(mounted.tools.get('canvas_api_access').description.includes('用户点击允许后自动授权'), 'Compiled edit card guidance must be present')
    for (const definition of mounted.tools.values()) assertObjectJsonSchema(definition.parameters)
    const nativeAgent = { id: 'offline-public', ctx: skillCtx }
    const nativeScope = createScope(skillCtx, nativeAgent, { parent: scopeOf(skillCtx) })
    nativeAgent.ctx = nativeScope.ctx
    const publicResult = await skillCtx.tools.execute({ agent: nativeAgent, name: 'canvas_api_capabilities', arguments: {},
      signal: new AbortController().signal, callId: 'offline-public-call' })
    assert.equal(publicResult.isError, false, JSON.stringify(publicResult))
    assert.deepEqual(publicResult.value, { ok: true, apiVersion: '1.0', data: { compiled: true } })
    assert.equal((await skillCtx.skills.get('canvas-api-operation', { scope: scopeOf(skillCtx) })).metadata.sha256, canvasApiSkills.skills[0].sha256)
    const { CanvasSkills } = await import('../lib/agent-preset.js')
    const agent = { id: 'offline-skills', ctx: skillCtx, session: { snapshotEvents: () => [] } }
    const familyMethods = { 'canvas-gpt-image-prompt': ['image', 'gpt-image'], 'canvas-banana-image-prompt': ['image', 'banana'],
      'canvas-seedream-image-prompt': ['image', 'seedream'], 'canvas-seedance-video-prompt': ['video', 'seedance'],
      'canvas-minimax-video-prompt': ['video', 'minimax'], 'canvas-wan-video-prompt': ['video', 'wan'], 'canvas-kling-video-prompt': ['video', 'kling'],
      'canvas-tts-specification': ['audio', 'fish-audio'], 'canvas-seed-audio-prompt': ['audio', 'seed-audio'] }
    let planningModels = []
    const generationModels = { selections: () => Object.fromEntries(['image', 'video', 'audio'].map((kind) =>
      [kind, planningModels.find((plan) => plan.kind === kind) ? { modelId: `offline-${kind}` } : null])),
    pin: (_agent, kind) => planningModels.find((plan) => plan.kind === kind) }
    const coordinator = { member: () => ({ role: 'shots', rootId: 'offline-root' }), session: () => ({ canvas: null }),
      rootAgent: () => agent, generationModels,
      binding: () => ({ projectId: 'offline', taskId: 'offline', sourceIds: [], artifactIds: [], nodeIds: [], assetIds: [], skillNames: ['canvas-director-intent'] }) }
    const loader = new CanvasSkills(skillCtx, coordinator, 'shots'), signal = new AbortController().signal
    assert.throws(() => new CanvasSkills(skillCtx, coordinator, 'voice'),
      (error) => error?.code === 'AGENT_ROLE_DISABLED', 'Paused voice role must not register methods in the compiled host')
    await loader.required(agent, signal)
    assert(loader.context(agent).includes('导演意图') && !loader.context(agent).includes('<skill_content name="canvas-shot-sequence-design"'))
    const resource = await loader.resource(agent, 'canvas-shot-sequence-design', 'references/sequence-template.md', signal)
    assert(resource.content.includes('镜头序列模板') && !resource.executable)
    assert.deepEqual((await loader.list(agent, signal)).skills.map((skill) => skill.name).sort(),
      ['canvas-creative-source-reading', 'canvas-model-aware-references', 'canvas-generation-prompt-craft', 'canvas-saved-artifact-handoff',
        'canvas-director-intent', 'canvas-shot-sequence-design', 'canvas-shot-composition', 'canvas-video-shot-prompt',
        'canvas-seedance-video-prompt', 'canvas-minimax-video-prompt', 'canvas-wan-video-prompt', 'canvas-kling-video-prompt'].sort())
    let checkedReferences = 0
    const checkedResources = new Set()
    for (const role of ['main', 'story', 'shots', 'audio', 'review', 'assets', 'executor']) {
      planningModels = []
      const roleScope = createScope(skillCtx, { role }, { parent: scopeOf(skillCtx) })
      try {
        const reader = { id: `offline-${role}`, ctx: roleScope.ctx, session: { snapshotEvents: () => [] } }
        const bound = { ...coordinator, member: () => ({ role, rootId: 'offline-root' }),
          binding: () => ({ projectId: 'offline', taskId: role, sourceIds: [], artifactIds: [], nodeIds: [], assetIds: [], planningModels }) }
        const methods = new CanvasSkills(roleScope.ctx, bound, role)
        await methods.required(reader, signal)
        const available = await methods.list(reader, signal)
        if (role === 'main') assert.deepEqual(available.skills.filter((skill) => skill.loaded).map((skill) => skill.name),
          ['canvas-stage-user-review'], 'Only the stage-review method is required by default; other main methods remain task-loaded')
        for (const skill of available.skills) for (const path of skill.resources) {
          const family = familyMethods[skill.name]
          planningModels = family ? [{ kind: family[0], modelId: `offline-${family[0]}`, approvalId: 'offline',
            fingerprint: skill.name, model: { promptFamily: family[1] } }] : []
          const actual = await methods.resource(reader, skill.name, path, signal)
          const expected = agentSkills.skills.find((item) => item.name === skill.name).resources[path]
          assert.equal(actual.sha256, expected)
          assert.equal(digest(actual.content), expected)
          assert.equal(actual.executable, false)
          assert(!methods.context(reader).includes(actual.content), 'Reference workbooks must not be injected into the body context')
          checkedReferences++
          checkedResources.add(`${skill.name}/${path}`)
        }
        if (available.skills.some((skill) => skill.name === 'canvas-seed-audio-prompt')) {
          planningModels = [{ kind: 'audio', modelId: 'offline-audio', approvalId: 'offline',
            fingerprint: 'canvas-seed-audio-prompt', model: { promptFamily: 'seed-audio' } }]
          const loaded = await methods.load(reader, 'canvas-seed-audio-prompt', signal)
          assert.equal(loaded.metadata.sha256, agentSkills.skills.find((skill) => skill.name === 'canvas-seed-audio-prompt').sha256)
        }
      } finally { await roleScope.dispose() }
    }
    assert.equal(checkedReferences, 65, 'All seven enabled roles must load their allowed private, shared and matching model references from the compiled package')
    assert.equal(checkedResources.size, 32, 'All 32 reviewed resource identities must be verified')
  } finally { await skillScope.dispose() }
  const dataDir = await mkdtemp(join(checkDir, 'runtime-'))
  const routes = new Map(); const cleanup = []; const records = new Map()
  const agentServices = {
    root: { on: () => () => {} },
    reflect: { provide: () => {} },
    sessionController: { selectModel: async () => ({}), modelCatalog: async () => ({ groups: [] }) },
    agents: { get: () => undefined },
    agentPresets: { composedPreset: () => undefined, remoteExportList: async () => ({ presets: [
      { id: 'standard', isDefault: true }, { id: 'canvas-creator', name: '无限画布', isDefault: false },
      ...['story', 'assets', 'shots', 'audio', 'review', 'voice'].map((role) => ({ id: `canvas-${role}`, isDefault: false })),
    ] }) },
  }
  try {
    const { apply } = await import('../lib/index.js')
    await apply({
      ...agentServices,
      effect: (setup) => { cleanup.push(setup()) },
      credentials: { readRecord: async (id) => records.get(id), modifyRecord: async (id, mutate) => { const next = await mutate(records.get(id)); records.set(id, next); return next } },
      connection: { fetch: { register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path) } } },
    }, { dataDir })
    assert.deepEqual((await agentServices.agentPresets.remoteExportList()).presets.map((preset) => preset.id), ['standard', 'canvas-creator'])
    // Harness0.2.1-rc.2's streaming bridge always adds a body; WHATWG
    // Request rejects GET/HEAD bodies before the plugin handler is reached.
    for (const entry of routes.values()) if (entry.requestBody === 'streaming')
      assert(entry.methods.every((method) => !['GET', 'HEAD'].includes(method)), 'Bodyless methods must use a buffered route')
    const route = routes.get('/api/canvas/v2/catalog')
    assert(route, 'missing catalog route')
    const create = await route.fetch(new Request('http://localhost/api/canvas/v2/catalog', { method: 'POST', body: JSON.stringify({ requestId: randomUUID(), operation: 'canvas-create', name: 'Artifact smoke' }) }))
    assert.equal(create.status, 409)
    assert.deepEqual(await create.json(), { error: '请前往设置页面设置对象存储', code: 'STORAGE_NOT_CONFIGURED' })
    assert.deepEqual(await (await route.fetch(new Request('http://localhost/api/canvas/v2/catalog'))).json(), { folders: [], canvases: [] })
    const storageRoute = routes.get('/api/canvas/v2/storage')
    assert.equal((await (await storageRoute.fetch(new Request('http://localhost/api/canvas/v2/storage'))).json()).configured, false)
    // Seed only this isolated database after closing the compiled Host. No network or real AK.
    for (const dispose of cleanup.splice(0).reverse()) await dispose()
    const providerId = randomUUID(), credentialRef = `dsh-canvas/key-${randomUUID()}`
    records.set(credentialRef, { kind: 'api-key', key: JSON.stringify({ accessKeyId: 'offline-smoke-ak', accessKeySecret: 'offline-smoke-sk' }) })
    const config = { id: providerId, type: 'aliyun-oss', name: 'Offline smoke', region: 'oss-cn-hangzhou', bucket: 'offline-smoke-bucket',
      endpoint: 'https://oss-cn-hangzhou.aliyuncs.com', prefix: 'dsh-canvas', revision: 1, verifiedAt: Date.now(), credentialRef }
    const database = new DatabaseSync(join(dataDir, 'canvas.sqlite'))
    try {
      database.exec('PRAGMA foreign_keys=ON; BEGIN IMMEDIATE')
      database.prepare('INSERT INTO storage_providers VALUES(?,?,?,?,?,?)').run(providerId, 'local-owner', JSON.stringify(config), credentialRef, credentialRef, Date.now())
      database.prepare('UPDATE owner_settings SET active_storage_provider_id=?,storage_revision=1 WHERE owner_id=?').run(providerId, 'local-owner')
      database.exec('COMMIT')
    } finally { database.close() }
    await apply({
      ...agentServices,
      effect: (setup) => { cleanup.push(setup()) },
      credentials: { readRecord: async (id) => records.get(id), modifyRecord: async (id, mutate) => { const next = await mutate(records.get(id)); records.set(id, next); return next } },
      connection: { fetch: { register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path) } } },
    }, { dataDir })
    const configuredCreate = await routes.get('/api/canvas/v2/catalog').fetch(new Request('http://localhost/api/canvas/v2/catalog', {
      method: 'POST', body: JSON.stringify({ requestId: randomUUID(), operation: 'canvas-create', name: 'Artifact smoke' }),
    }))
    assert.equal(configuredCreate.status, 200)
    const { id } = await configuredCreate.json()
    const graph = await routes.get('/api/canvas/v2/graph').fetch(new Request(`http://localhost/api/canvas/v2/graph?canvas=${id}`))
    assert.equal(graph.status, 200); assert.equal((await graph.json()).graphRevision, 0)
    assert.equal(routes.size, 57)
    const voiceCatalogRoute = routes.get('/api/canvas/v2/doubao-voice-catalog')
    const voiceCatalogResponse = await voiceCatalogRoute.fetch(new Request('http://localhost/api/canvas/v2/doubao-voice-catalog'))
    assert.equal(voiceCatalogResponse.status, 200)
    const voiceCatalog = await voiceCatalogResponse.json()
    assert.equal(voiceCatalog.voices.length, 606)
    assert.equal(new Set(voiceCatalog.voices.map((v) => v.voiceType)).size, 601)
    assert.equal(voiceCatalog.voices.filter((v) => v.modelFamily === 'tts-2.0').length, 473)
    const manualVoice = { id: randomUUID(), name: '手动测试音色', voiceType: 'manual_fixture_voice', modelFamily: 'tts-2.0' }
    const saveVoices = await voiceCatalogRoute.fetch(new Request('http://localhost/api/canvas/v2/doubao-voice-catalog', {
      method: 'POST', body: JSON.stringify({ ...voiceCatalog, voices: [...voiceCatalog.voices, manualVoice] }),
    }))
    assert.equal(saveVoices.status, 200)
    assert.equal((await saveVoices.json()).revision, 1)
    assert.equal((await voiceCatalogRoute.fetch(new Request('http://localhost/api/canvas/v2/doubao-voice-catalog', {
      method: 'POST', body: JSON.stringify(voiceCatalog),
    }))).status, 409)
    const operatorSession = await (await routes.get('/api/canvas/v2/operator-session').fetch(new Request('http://localhost/api/canvas/v2/operator-session?sessionId=offline'))).json()
    assert.equal(operatorSession.eligible, false)
    assert.deepEqual(operatorSession.approvals, [])
    assert.equal(operatorSession.activeOperationCanvasId, null)
    assert.equal(operatorSession.activeCanvasId, null)
    assert.equal((await routes.get('/api/canvas/v2/agent-stage').fetch(
      new Request('http://localhost/api/canvas/v2/agent-stage?sessionId=offline&operationId=missing'))).status, 404)
    const spaceRoute = routes.get('/api/canvas/v2/agent-space-assets')
    const spaceResponse = await spaceRoute.fetch(new Request('http://localhost/api/canvas/v2/agent-space-assets'))
    assert.equal(spaceResponse.status, 200)
    const space = await spaceResponse.json()
    assert.equal(space.version, pkg.version)
    assert(space.actions.length >= 87 && space.files.length >= 177)
    assert.equal(space.actions.find((entry) => entry.role === 'main' && entry.action === 'idle-front')?.code, 'M09')
    for (const role of space.roles) {
      const front = space.actions.find((entry) => entry.role === role.id && entry.action === 'work-front')
      assert(front?.loop && front.duration > 0, `Missing delivered frontal loop for ${role.id}`)
      assert(space.files.some((entry) => entry.file === front.video), `Missing frontal video for ${role.id}`)
      assert(space.files.some((entry) => entry.file === front.poster), `Missing frontal poster for ${role.id}`)
    }
    for (const entry of space.files) assert.equal(lib[`lib/agent-space/${entry.file}`], entry.sha256)
    assert.equal((await spaceRoute.fetch(new Request('http://localhost/api/canvas/v2/agent-space-assets?file=../schema.sql'))).status, 404)
    const clip = space.files.find((entry) => entry.mime === 'video/webm')
    const loadedClip = await spaceRoute.fetch(new Request(`http://localhost/api/canvas/v2/agent-space-assets?file=${clip.file}&hash=${clip.sha256}`))
    assert.equal(digest(Buffer.from(await loadedClip.arrayBuffer())), clip.sha256)
    const chatAudioRoute = routes.get('/api/canvas/v2/audio-result')
    assert(chatAudioRoute && chatAudioRoute.methods.length === 1 && chatAudioRoute.methods[0] === 'GET')
    assert.equal((await chatAudioRoute.fetch(new Request(`http://localhost/api/canvas/v2/audio-result?canvas=${id}`))).status, 400)
    assert.equal((await chatAudioRoute.fetch(new Request(`http://localhost/api/canvas/v2/audio-result?canvas=${id}&taskId=${randomUUID()}`))).status, 404)
    assert.equal((await routes.get('/api/canvas/v2/agent-collaboration').fetch(
      new Request('http://localhost/api/canvas/v2/agent-collaboration?sessionId=offline'))).status, 200)
    assert.equal((await routes.get('/api/canvas/v2/agent-reference-choices').fetch(
      new Request('http://localhost/api/canvas/v2/agent-reference-choices?sessionId=offline'))).status, 403)
    assert.equal((await routes.get('/api/canvas/v2/agent-reference-resolve').fetch(
      new Request('http://localhost/api/canvas/v2/agent-reference-resolve', { method: 'POST', body: '{}' }))).status, 400)
    const presentationState = routes.get('/api/canvas/v2/agent-presentation')
    const idlePresentation = await (await presentationState.fetch(new Request('http://localhost/api/canvas/v2/agent-presentation?sessionId=offline'))).json()
    assert.match(idlePresentation.cursors.streamId, /^[a-f0-9-]{36}$/)
    assert.deepEqual(idlePresentation, { intent: null,
      cursors: { streamId: idlePresentation.cursors.streamId, sequence: 0, floor: 1, active: [], events: [] } })
    const presentationStream = await routes.get('/api/canvas/v2/agent-presentation-events').fetch(
      new Request('http://localhost/api/canvas/v2/agent-presentation-events?sessionId=offline'))
    assert.equal(presentationStream.headers.get('content-type'), 'text/event-stream')
    const presentationReader = presentationStream.body.getReader()
    assert.equal(new TextDecoder().decode((await presentationReader.read()).value), `data: ${JSON.stringify(idlePresentation)}\n\n`)
    await presentationReader.cancel()
    for (const suffix of ['agent-presence', 'agent-view', 'agent-presentation-ack']) {
      const invalid = await routes.get(`/api/canvas/v2/${suffix}`).fetch(new Request(`http://localhost/api/canvas/v2/${suffix}?canvas=${id}`, {
        method: 'POST', body: '{}',
      }))
      assert.equal(invalid.status, 400)
    }
    const reviewSettings = routes.get('/api/canvas/v2/seedance-review-settings')
    const masked = await reviewSettings.fetch(new Request('http://localhost/api/canvas/v2/seedance-review-settings'))
    assert.equal(masked.status, 200)
    assert.equal((await masked.json()).profiles.length, 2)
    const reviewPage = await routes.get('/api/canvas/v2/asset-reviews').fetch(new Request(`http://localhost/api/canvas/v2/asset-reviews?canvas=${id}`))
    assert.deepEqual(await reviewPage.json(), { items: [], revision: 0, busy: false })
    // Invoke the compiled ESM Host + native CJS signer using offline credentials.
    const originalFetch = globalThis.fetch, signedCalls = []
    globalThis.fetch = async (url, init) => {
      const endpoint = new URL(String(url)), body = JSON.parse(init.body)
      assert.equal(endpoint.searchParams.get('Action'), 'ListAssetGroups')
      assert.equal(body.ProjectName, 'offline-project')
      assert.deepEqual(body.Filter, { GroupType: 'AIGC' })
      assert.equal(body.MaxResults, 1)
      const region = endpoint.hostname.includes('byteplus') ? 'ap-southeast-1' : 'cn-beijing'
      assert(String(init.headers.Authorization).includes(`/${region}/ark/request`))
      assert.equal(init.headers['X-Content-Sha256'], digest(init.body))
      signedCalls.push(region)
      return Response.json({ Result: { Items: [] } })
    }
    try {
      for (const provider of ['bytedance', 'byteplus']) {
        const saved = await reviewSettings.fetch(new Request('http://localhost/api/canvas/v2/seedance-review-settings', {
          method: 'POST', body: JSON.stringify({ provider, revision: 0, projectName: 'offline-project',
            accessKeyId: 'offline-review-ak', accessKeySecret: 'offline-review-sk' }),
        }))
        assert.equal(saved.status, 200)
        const value = await saved.json()
        assert(!JSON.stringify(value).includes('offline-project') && !JSON.stringify(value).includes('offline-review'))
        const test = await routes.get('/api/canvas/v2/seedance-review-settings-test').fetch(new Request('http://localhost/api/canvas/v2/seedance-review-settings-test', {
          method: 'POST', body: JSON.stringify({ provider }),
        }))
        assert.equal(test.status, 200, JSON.stringify(await test.json()))
        const reveal = await routes.get('/api/canvas/v2/settings-secret').fetch(new Request('http://localhost/api/canvas/v2/settings-secret', {
          method: 'POST', body: JSON.stringify({ scope: 'seedance-review', provider, field: 'projectName' }),
        }))
        assert.equal(reveal.headers.get('Cache-Control'), 'no-store')
        assert.deepEqual(await reveal.json(), { value: 'offline-project' })
      }
      assert.deepEqual(signedCalls, ['cn-beijing', 'ap-southeast-1'])
    } finally {
      for (const dispose of cleanup.splice(0).reverse()) await dispose()
      globalThis.fetch = originalFetch
    }
    // Remove only the isolated offline fixture profiles before further smoke checks.
    const reviewDb = new DatabaseSync(join(dataDir, 'seedance-review.sqlite'))
    reviewDb.prepare('DELETE FROM review_profiles').run(); reviewDb.close()
    await apply({
      ...agentServices,
      effect: (setup) => { cleanup.push(setup()) },
      credentials: { readRecord: async (key) => records.get(key), modifyRecord: async (key, mutate) => { const next = await mutate(records.get(key)); records.set(key, next); return next } },
      connection: { fetch: { register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path) } } },
    }, { dataDir })
    const imageModels = await routes.get('/api/canvas/v2/models').fetch(new Request('http://localhost/api/canvas/v2/models'))
    assert.equal(imageModels.status, 200)
    const catalog = (await imageModels.json()).models
    assert.equal(catalog.length, 39)
    const kling = catalog.filter((model) => model.protocol === 'kling-video')
    assert.equal(kling.length, 2)
    assert.deepEqual(kling.map((model) => model.api_base), ['https://api.modellink.online', 'https://api-beijing.klingai.com'])
    assert(kling.every((model) => model.capabilities.videoModes.length === 2 && !model.capabilities.supportsAudioToggle
      && model.capabilities.maxReferences === 15 && model.capabilities.secondsRange.max === 30))
    assert(catalog.every((model) => model.configurable && !model.has_api_key))
    const gptCatalog = catalog.filter((model) => model.protocol === 'openai-image')
    assert.equal(gptCatalog.length, 4)
    assert(gptCatalog.every((model) => model.capabilities.sizePresets.length === 23))
    for (const model of gptCatalog) {
      const oneK = model.capabilities.sizePresets.filter((preset) => preset.resolution === '1K')
      for (const [ratio, size] of [['16:9', '1280x720'], ['9:16', '720x1280'], ['21:9', '1344x576']])
        assert(oneK.some((preset) => preset.ratio === ratio && preset.size === size))
    }
    const bananaCatalog = catalog.filter((model) => model.protocol === 'gemini-image')
    assert.equal(bananaCatalog.length, 8)
    for (const model of bananaCatalog) {
      assert(['https://generativelanguage.googleapis.com', 'https://api.modellink.online'].includes(model.api_base))
      assert.deepEqual(model.capabilities.counts, [1])
      assert.equal(model.capabilities.defaultSize, '1024x1024')
      const presets = model.capabilities.sizePresets
      assert.equal(presets.length, model.model_id === 'gemini-3.1-flash-lite-image' ? 10 : model.model_id === 'gemini-3.1-flash-image' ? 40 : 30)
      assert(presets.some((preset) => preset.ratio === '21:9' && preset.resolution === '1K' && preset.size === '1584x672'))
    }
    const seedreamCatalog = catalog.filter((model) => model.protocol === 'seedream-image')
    assert.equal(seedreamCatalog.length, 6)
    for (const model of seedreamCatalog) {
      const dola = model.model_id.startsWith('dola-'), pro = model.model_id.includes('-pro-')
      assert.equal(model.model_id, `${dola ? 'dola' : 'doubao'}-seedream-5-0-${pro ? 'pro-260628' : '260128'}`)
      assert(dola ? model.api_base === 'https://ark.ap-southeast.bytepluses.com/api/v3'
        : ['https://api.modellink.online/v1', 'https://ark.cn-beijing.volces.com/api/v3'].includes(model.api_base))
      assert.equal(model.capabilities.sizePresets.length, 24)
      assert.equal(model.capabilities.defaultSize, '2048x2048')
      assert.equal(model.capabilities.maxReferences, pro ? 10 : 14)
      assert.deepEqual(model.capabilities.counts, [1])
      const { capabilities, has_api_key, api_key_mask, configurable, ...record } = model
      const official = model.api_base !== 'https://api.modellink.online/v1'
      const configure = (input) => routes.get('/api/canvas/v2/models').fetch(new Request('http://localhost/api/canvas/v2/models', {
        method: 'POST', body: JSON.stringify(input),
      }))
      if (official) assert.equal((await configure({ ...record, api_key: 'offline-smoke-key' })).status, 400)
      const saved = await configure({ ...record, api_key: 'offline-smoke-key', ...(official ? { endpoint_id: 'ep-offline-smoke' } : {}) })
      assert.equal(saved.status, 200)
      const actual = (await saved.json()).models.find((item) => item.id === model.id)
      assert.equal(actual.model_id, model.model_id); assert.equal(actual.name, model.name); assert.equal(actual.has_api_key, true)
      assert.equal(actual.endpoint_id, official ? 'ep-offline-smoke' : undefined)
      const reveal = await routes.get('/api/canvas/v2/settings-secret').fetch(new Request('http://localhost/api/canvas/v2/settings-secret', {
        method: 'POST', body: JSON.stringify({ scope: 'model', id: model.id, field: 'api_key' }),
      }))
      assert.equal(reveal.status, 200); assert.equal(reveal.headers.get('Cache-Control'), 'no-store')
      assert.deepEqual(await reveal.json(), { value: 'offline-smoke-key' })
    }
    const videoCatalog = catalog.filter((model) => model.protocol === 'seedance-video')
    assert.equal(videoCatalog.length, 12)
    for (const model of videoCatalog) {
      assert.equal(model.kind, 'video')
      const nsfw = model.model_id.startsWith('dreamina-')
      assert(nsfw ? model.api_base === 'https://ark.ap-southeast.bytepluses.com/api/v3'
        : ['https://api.modellink.online/seedance/api/v3', 'https://ark.cn-beijing.volces.com/api/v3'].includes(model.api_base))
      assert.equal(model.capabilities.secondsRange.max, model.model_id.includes('-2-5-') ? 30 : 15)
      assert.deepEqual(model.capabilities.referenceKinds, ['image', 'video', 'audio'])
      assert.deepEqual(model.capabilities.counts, [1])
      const { capabilities, has_api_key, api_key_mask, configurable, ...record } = model
      const configure = (input) => routes.get('/api/canvas/v2/models').fetch(new Request('http://localhost/api/canvas/v2/models', {
        method: 'POST', body: JSON.stringify(input),
      }))
      const official = !model.api_base.includes('modellink')
      if (official) assert.equal((await configure({ ...record, api_key: 'offline-video-key' })).status, 400)
      const response = await configure({ ...record, api_key: 'offline-video-key', ...(official ? { endpoint_id: 'ep-offline-video' } : {}) })
      assert.equal(response.status, 200)
      const actual = (await response.json()).models.find((item) => item.id === model.id)
      assert.equal(actual.name, model.name); assert.equal(actual.model_id, model.model_id)
      assert.equal(actual.endpoint_id, official ? 'ep-offline-video' : undefined)
    }
    const wanCatalog = catalog.filter((model) => model.protocol === 'wan-video')
    assert.equal(wanCatalog.length, 2)
    for (const model of wanCatalog) {
      assert.equal(model.api_base, 'https://maas.qianwenaiapi.com/api/v1')
      assert.deepEqual(model.capabilities.secondsRange, { min: 2, max: 30, step: 1 })
      assert.equal(model.capabilities.sizePresets.length, 21)
      assert.deepEqual(model.capabilities.referenceKinds, ['image', 'video', 'audio'])
      const { capabilities, has_api_key, api_key_mask, configurable, ...record } = model
      const saved = await routes.get('/api/canvas/v2/models').fetch(new Request('http://localhost/api/canvas/v2/models', {
        method: 'POST', body: JSON.stringify({ ...record, api_key: 'offline-wan-key' }),
      }))
      assert.equal(saved.status, 200)
      const configured = (await saved.json()).models.find((item) => item.id === model.id)
      assert.equal(configured.model_id, model.model_id); assert.equal(configured.has_api_key, true)
      assert.equal(configured.endpoint_id, undefined)
      const rejected = await routes.get('/api/canvas/v2/models').fetch(new Request('http://localhost/api/canvas/v2/models', {
        method: 'POST', body: JSON.stringify({ ...record, api_base: 'https://api.modellink.online/wan/api/v1', api_key: 'offline-disabled-key' }),
      }))
      assert.equal(rejected.status, 400); assert.equal((await rejected.json()).code, 'MODEL_NOT_SUPPORTED')
    }
    const h3Catalog = catalog.filter((model) => model.protocol === 'minimax-video')
    assert.equal(h3Catalog.length, 5)
    assert.deepEqual(h3Catalog.filter((model) => model.api_base.includes('modellink')).map((model) => model.model_id), ['MiniMax-H3'])
    for (const model of h3Catalog) {
      assert(['https://api.modellink.online/hailuo', 'https://api.minimax.cn'].includes(model.api_base))
      assert.equal(model.capabilities.secondsRange.min, model.model_id === 'MiniMax-H3-Max' ? 5 : 4)
      assert.equal(model.capabilities.secondsRange.max, 15)
      assert.equal(model.capabilities.supportsAudioToggle, false)
      const { capabilities, has_api_key, api_key_mask, configurable, ...record } = model
      const saved = await routes.get('/api/canvas/v2/models').fetch(new Request('http://localhost/api/canvas/v2/models', {
        method: 'POST', body: JSON.stringify({ ...record, api_key: 'offline-h3-key' }),
      }))
      assert.equal(saved.status, 200)
      const configured = (await saved.json()).models.find((item) => item.id === model.id)
      assert.equal(configured.has_api_key, true); assert.equal(configured.api_base, model.api_base)
      assert.equal(configured.endpoint_id, undefined)
    }
    const taskSearch = await routes.get('/api/canvas/v2/task-search').fetch(new Request('http://localhost/api/canvas/v2/task-search'))
    assert.equal(taskSearch.status, 200)
    assert.deepEqual(await taskSearch.json(), { items: [], total: 0, page: 1, pageSize: 10, upperBound: 0 })
    const ttsSettings = await routes.get('/api/canvas/v2/tts-settings').fetch(new Request('http://localhost/api/canvas/v2/tts-settings'))
    assert.equal((await ttsSettings.json()).configured, false)
    const node = { id: randomUUID(), kind: 'tts-generation', title: 'TTS smoke', position: { x: 0, y: 0 }, modelId: null,
      prompt: '(happy) Hello', params: { type: 'tts', reference_id: '', speed: 1, volume: 0 }, assetId: null, selectedResultId: null }
    const canonical = (value) => value === null || typeof value !== 'object' ? JSON.stringify(value)
      : Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
      : `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`
    const mutation = await routes.get('/api/canvas/v2/graph').fetch(new Request(`http://localhost/api/canvas/v2/graph?canvas=${id}`, {
      method: 'POST', body: JSON.stringify({ mutationId: randomUUID(), baseRevision: 0, nodes: [{ value: node, hash: digest(canonical(node)) }], edges: [], deleteNodes: [], deleteEdges: [] }),
    }))
    assert.equal(mutation.status, 200); assert.deepEqual((await mutation.json()).graph.nodes, [node])
    const noService = await routes.get('/api/canvas/v2/tts-generate').fetch(new Request(`http://localhost/api/canvas/v2/tts-generate?canvas=${id}`, {
      method: 'POST', body: JSON.stringify({ requestId: randomUUID(), nodeId: node.id, revision: 1 }),
    }))
    assert.equal(noService.status, 400); assert.equal((await noService.json()).code, 'TTS_NOT_CONFIGURED')
    // Compiled streaming resume survives a full Host / Worker restart. Invalid bytes
    // make final format rejection offline: no object upload or model call is issued.
    const uploadId = randomUUID(), chunkBytes = 4 * 1024 * 1024
    const uploadStart = await routes.get('/api/canvas/v2/upload-start').fetch(new Request(`http://localhost/api/canvas/v2/upload-start?canvas=${id}`, {
      method: 'POST', body: JSON.stringify({ requestId: uploadId, filename: 'offline.png', kind: 'image', size: chunkBytes + 4, position: { x: 0, y: 0 } }),
    }))
    assert.equal(uploadStart.status, 201)
    const firstChunk = Buffer.alloc(chunkBytes, 3)
    const receiveChunk = await routes.get('/api/canvas/v2/upload').fetch(new Request(`http://localhost/api/canvas/v2/upload?canvas=${id}&id=${uploadId}&kind=image&offset=0`, {
      method: 'POST', body: firstChunk, headers: { 'x-canvas-filename': 'offline.png', 'x-canvas-chunk-sha256': digest(firstChunk) },
    }))
    assert.equal(receiveChunk.status, 200)
    assert.equal((await receiveChunk.json()).offset, chunkBytes)
    for (const dispose of cleanup.splice(0).reverse()) await dispose()
    await apply({
      ...agentServices,
      effect: (setup) => { cleanup.push(setup()) },
      credentials: { readRecord: async (key) => records.get(key), modifyRecord: async (key, mutate) => { const next = await mutate(records.get(key)); records.set(key, next); return next } },
      connection: { fetch: { register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path) } } },
    }, { dataDir })
    const resumed = await routes.get('/api/canvas/v2/upload-status').fetch(new Request(`http://localhost/api/canvas/v2/upload-status?canvas=${id}&id=${uploadId}`))
    assert.equal(resumed.status, 200); assert.equal((await resumed.json()).offset, chunkBytes)
    const lastChunk = Buffer.alloc(4, 3)
    assert.equal((await routes.get('/api/canvas/v2/upload').fetch(new Request(`http://localhost/api/canvas/v2/upload?canvas=${id}&id=${uploadId}&kind=image&offset=${chunkBytes}`, {
      method: 'POST', body: lastChunk, headers: { 'x-canvas-filename': 'offline.png', 'x-canvas-chunk-sha256': digest(lastChunk) },
    }))).status, 200)
    const rejected = await routes.get('/api/canvas/v2/upload-complete').fetch(new Request(`http://localhost/api/canvas/v2/upload-complete?canvas=${id}`, {
      method: 'POST', body: JSON.stringify({ id: uploadId }),
    }))
    assert.equal(rejected.status, 415); assert.equal((await rejected.json()).code, 'UNSUPPORTED_MEDIA')
    assert.equal((await routes.get('/api/canvas/v2/upload-cancel').fetch(new Request(`http://localhost/api/canvas/v2/upload-cancel?canvas=${id}`, {
      method: 'POST', body: JSON.stringify({ id: uploadId }),
    }))).status, 200)
    // Exercise the compiled same-origin waveform branch offline, before any OSS read.
    for (const dispose of cleanup.splice(0).reverse()) await dispose()
    const audioId = randomUUID(), audioHash = digest('offline-audio')
    const audioDb = new DatabaseSync(join(dataDir, 'canvas.sqlite'))
    try {
      const location = audioDb.prepare('SELECT id FROM canvas_storage_locations WHERE canvas_id=?').get(id)
      audioDb.prepare(`INSERT INTO canvas_assets(canvas_id,id,kind,origin_kind,name_snapshot,storage_id,file_name,file_name_key,
        object_key,mime,bytes,file_hash,file_state,content_hash,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id, audioId, 'audio', 'upload', 'Smoke audio', location.id, 'smoke.mp3', 'smoke.mp3',
          'dsh-canvas/offline/smoke.mp3', 'audio/mpeg', 64, audioHash, 'ready', audioHash, 1, 1)
      audioDb.prepare('INSERT INTO asset_variants VALUES(?,?,?,?)').run(id, audioId, 'waveform',
        JSON.stringify({ providerId, objectKey: 'dsh-canvas/offline/waveform.json', mime: 'application/json', bytes: 8193, sha256: audioHash }))
    } finally { audioDb.close() }
    await apply({
      ...agentServices,
      effect: (setup) => { cleanup.push(setup()) },
      credentials: { readRecord: async (key) => records.get(key), modifyRecord: async (key, mutate) => { const next = await mutate(records.get(key)); records.set(key, next); return next } },
      connection: { fetch: { register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path) } } },
    }, { dataDir })
    const waveform = await routes.get('/api/canvas/v2/media').fetch(new Request(`http://localhost/api/canvas/v2/media?canvas=${id}&id=${audioId}&variant=waveform`))
    assert.equal(waveform.status, 422); assert.equal((await waveform.json()).code, 'WAVEFORM_UNAVAILABLE')
    assert.equal(waveform.headers.get('location'), null)
    const original = await routes.get('/api/canvas/v2/media').fetch(new Request(`http://localhost/api/canvas/v2/media?canvas=${id}&id=${audioId}`))
    assert.equal(original.status, 307)
    const sourcePaths = [...await files('src'), ...await files('scripts'), ...await files('tests'), ...await files('docs'), ...await files('.trae/skills'), ...await files('designs', true), 'README.md', 'LICENSE', 'NOTICE.md', 'AGENTS.md', 'package.json', 'package-lock.json', 'tsconfig.json', 'tsconfig.base.json', 'tsconfig.host.json', 'tsconfig.client.json', 'vitest.config.ts', 'cordis.patch.yml']
    const source = await hashes(sourcePaths)
    const manifest = { name: pkg.name, version: pkg.version, ...(sourceOnly ? { verificationMode: 'source-only', installed: false } : {}),
      node: process.version, npm: execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim(), source, sourceHash: digest(JSON.stringify(source)), lib, libHash: digest(JSON.stringify(lib)), reproducible: true, compiledHostSmoke: 'passed', compiledSkillSmoke: 'passed', compiledCanvasApiSmoke: 'passed', agentSkills, canvasApiSkills, imgFxSource }
    const manifestPath = sourceOnly ? join(checkDir, `${pkg.name}-${pkg.version}.source-only.manifest.json`) : `${pkg.name}-${pkg.version}.manifest.json`
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2))
    console.log(`Reproducible lib ${manifest.libHash}; compiled Host/Worker/schema startup passed`)
    if (sourceOnly) console.log(`Source-only verification saved to ${manifestPath}; installed release manifest retained`)
  } finally {
    for (const dispose of cleanup.reverse()) await dispose()
    await rm(dataDir, { recursive: true, force: true })
  }
}
