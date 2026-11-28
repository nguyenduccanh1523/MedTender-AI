import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'

const clean = await readFile(new URL('../../../ai/tests/fixtures/native-text.pdf', import.meta.url))
const marked = Buffer.concat([clean, Buffer.from('\n% MedTender synthetic scanner canary\n')])
const hash = (algorithm, bytes) => createHash(algorithm).update(bytes).digest('hex')

if (process.argv[2] === 'signature') {
  process.stdout.write(`${hash('md5', marked)}:${marked.length}:MedTender.SyntheticCanary\n`)
} else {
  await run(process.argv[2] === 'outage')
}

async function run(outage) {
  const origin = new URL(process.env.PILOT_E2E_ORIGIN)
  assert.equal(origin.protocol, 'http:')
  assert.equal(origin.hostname, '127.0.0.1')
  assert.ok(origin.port && origin.port !== '3000')
  assert.match(process.env.PILOT_E2E_PASSWORD ?? '', /^[a-f0-9]{64}$/)

  const root = '/api/v1/organizations/benh-vien-med-tender-demo/documents'
  const headers = { 'x-medtender-request': 'web' }
  const login = await call('/api/v1/auth/login', {
    method: 'POST',
    json: { email: 'owner@medtender.demo', password: process.env.PILOT_E2E_PASSWORD },
  })
  headers.Cookie = login.headers.getSetCookie().map(cookie => cookie.split(';', 1)[0]).join('; ')
  assert.ok(headers.Cookie)

  const policy = await (await call(root + '/policy-consent')).json()
  if (!policy.hasConsented) await call(root + '/policy-consent', {
    method: 'POST',
    json: { policyVersion: policy.currentPolicyVersion, termsAccepted: true, privacyAccepted: true, aiNoticeAccepted: true },
  })

  const normal = await upload(clean)
  if (outage) {
    const result = await call(normal.complete, { method: 'POST', json: {}, expected: 503 })
    assert.match((await result.json()).message, /Bộ quét bảo mật/)
    const state = await (await call(normal.document)).json()
    assert.equal(state.latestVersion.scanStatus, 'PENDING')
    assert.equal(state.latestVersion.parseStatus, undefined)
    console.log('Scanner unavailable → API 503, upload remains PENDING, no parser job')
    return
  }

  const accepted = await (await call(normal.complete, { method: 'POST', json: {} })).json()
  assert.equal(accepted.latestVersion.scanStatus, 'CLEAN')
  let parsed
  for (let attempt = 0; attempt < 30; attempt++) {
    parsed = await (await call(normal.document)).json()
    if (parsed.latestVersion.parseStatus === 'READY') break
    await delay(1000)
  }
  assert.equal(parsed?.latestVersion.parseStatus, 'READY')

  const canary = await upload(marked)
  const blocked = await (await call(canary.complete, { method: 'POST', json: {} })).json()
  assert.equal(blocked.latestVersion.scanStatus, 'QUARANTINED')
  assert.equal(blocked.latestVersion.parseStatus, undefined)
  assert.equal(blocked.securityIncidentNotice?.isQuarantined, true)
  const version = `${canary.document}/versions/${blocked.latestVersion.id}`
  await call(version + '/download-link', { method: 'POST', json: {}, expected: 403 })
  await call(version + '/sources?unit=0', { expected: 409 })
  console.log('ClamAV verified: clean PDF reaches READY, benign canary is quarantined, download and parser access denied')

  async function upload(bytes) {
    const mime = 'application/pdf'
    const intent = await (await call(root + '/upload-intents', {
      method: 'POST',
      json: {
        title: 'Synthetic ClamAV drill ' + randomUUID(),
        originalFilename: 'scanner-fixture.pdf',
        mimeType: mime,
        sizeBytes: bytes.length,
        sha256: hash('sha256', bytes),
        classification: 'INTERNAL',
      },
    })).json()
    await call(intent.uploadUrl, { method: 'PUT', bytes, extra: {
      'Content-Type': mime, 'x-upload-token': intent.uploadToken,
    } })
    const document = `${root}/${intent.documentId}`
    return { document, complete: `${document}/versions/${intent.versionNumber}/complete` }
  }

  async function call(path, { method = 'GET', json, bytes, extra = {}, expected } = {}) {
    const url = new URL(path, origin)
    assert.equal(url.origin, origin.origin)
    const response = await fetch(url, {
      method, headers: { ...headers, ...extra, ...(json === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: json === undefined ? bytes : JSON.stringify(json),
      signal: AbortSignal.timeout(40_000),
    })
    const matches = expected === undefined ? response.ok : response.status === expected
    assert.ok(matches, `${method} ${url.pathname} returned ${response.status}, expected ${expected ?? '2xx'}`)
    return response
  }
}
