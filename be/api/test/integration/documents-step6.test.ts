import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { INestApplication } from '@nestjs/common'
import request from 'supertest'

import { localTestDatabaseUrl } from '../../../database/test-database-url'
import { ParseDocumentStage } from '../../../worker/src/stages/parse-document.stage'
import { createApp } from '../../src/bootstrap'
import { createPrismaClient } from '../../src/database/prisma-client'

const runId = randomUUID()
const email = `document-parser-${runId}@example.test`
const slug = `documents-${runId}`
const otherSlug = `other-documents-${runId}`
const admin = createPrismaClient(localTestDatabaseUrl('TEST_DATABASE_MIGRATION_URL'))
const web = { 'x-medtender-request': 'web' }
const stages: ParseDocumentStage[] = []
const environment: Record<string, string> = {}
let app: INestApplication
let parser: ChildProcess
let vault: string

function setEnv(key: string, value: string) {
  if (Object.hasOwn(process.env, key)) environment[key] = process.env[key]!
  process.env[key] = value
}

async function waitFor(predicate: () => Promise<boolean>, message: string) {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    if (await predicate()) return
    await delay(180)
  }
  throw new Error(message)
}

async function availablePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((done, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', done)
  })
  const address = server.address()
  await new Promise<void>(done => server.close(() => done()))
  if (!address || typeof address === 'string') throw new Error('Expected localhost TCP port')
  return address.port
}

beforeAll(async () => {
  vault = await mkdtemp(join(tmpdir(), 'medtender-documents-step6-'))
  setEnv('DATABASE_URL', localTestDatabaseUrl('TEST_DATABASE_URL'))
  setEnv('AUTH_JWT_SECRET', randomBytes(32).toString('hex'))
  setEnv('STORAGE_PROVIDER', 'local')
  setEnv('STORAGE_VAULT_DIR', vault)
  setEnv('DOCUMENT_PARSER_TOKEN', randomBytes(32).toString('hex'))
  const port = await availablePort()
  const origin = `http://127.0.0.1:${port}`
  setEnv('DOCUMENT_PARSER_ORIGIN', origin)
  parser = spawn('.venv/bin/python', [
    '-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(port),
  ], {
    cwd: resolve(__dirname, '../../../../ai'),
    env: { PATH: process.env.PATH, DOCUMENT_PARSER_TOKEN: process.env.DOCUMENT_PARSER_TOKEN },
    stdio: 'ignore',
  })
  await waitFor(async () => {
    if (parser.exitCode !== null) throw new Error('FastAPI test process exited')
    return (await fetch(origin + '/internal/v1/health/live').catch(() => null))?.ok ?? false
  }, 'FastAPI did not become ready')
  app = await createApp({ logger: false })
  await app.init()
}, 30_000)

afterAll(async () => {
  try {
    await Promise.all(stages.map(stage => stage.onApplicationShutdown()))
    parser?.kill()
    await app?.close()
    const orgs = await admin.organization.findMany({ where: { slug: { in: [slug, otherSlug] } } })
    const organizationId = { in: orgs.map(org => org.id) }
    await admin.$transaction([
      admin.tenderAuditLog.deleteMany({ where: { organizationId } }),
      admin.document.deleteMany({ where: { organizationId } }),
      admin.fileAsset.deleteMany({ where: { organizationId } }),
      admin.userPolicyConsent.deleteMany({ where: { organizationId } }),
      admin.organizationMembership.deleteMany({ where: { organizationId } }),
      admin.organization.deleteMany({ where: { id: organizationId } }),
      admin.user.deleteMany({ where: { email } }),
    ])
  } finally {
    for (const key of ['DATABASE_URL', 'AUTH_JWT_SECRET', 'STORAGE_PROVIDER', 'STORAGE_VAULT_DIR',
      'DOCUMENT_PARSER_TOKEN', 'DOCUMENT_PARSER_ORIGIN']) {
      if (Object.hasOwn(environment, key)) process.env[key] = environment[key]
      else delete process.env[key]
    }
    if (vault) await rm(vault, { recursive: true, force: true })
    await admin.$disconnect()
  }
}, 30_000)

it('queues one job on duplicate completion, persists source coordinates, and isolates results by workspace', async () => {
  const client = request(app.getHttpServer())
  const registered = await client.post('/api/v1/auth/register').set(web)
    .send({ name: 'Parser Owner', email, password: 'ExamplePass2026!' }).expect(201)
  const cookies: unknown = registered.headers['set-cookie']
  if (!Array.isArray(cookies)) throw new Error('Expected session cookies')
  const cookie = cookies.map((value: string) => value.split(';', 1)[0]).join('; ')
  expect(cookie.length).toBeGreaterThan(0)

  for (const organizationSlug of [slug, otherSlug]) {
    const organization = await admin.organization.create({ data: { name: 'Parser Test', slug: organizationSlug } })
    await admin.organizationMembership.create({
      data: { organizationId: organization.id, userId: registered.body.id, role: 'OWNER' },
    })
  }

  const base = `/api/v1/organizations/${slug}/documents`
  const accepted = await client.post(base + '/policy-consent').set(web).set('Cookie', cookie)
    .send({ termsAccepted: true, privacyAccepted: true, aiNoticeAccepted: true }).expect(201)
  expect(accepted.body.hasConsented).toBe(true)
  const pdf = await readFile(resolve(__dirname, '../../../../ai/tests/fixtures/native-text.pdf'))
  const intent = await client.post(base + '/upload-intents').set(web).set('Cookie', cookie).send({
    title: 'Parser fixture',
    originalFilename: 'fixture.pdf',
    mimeType: 'application/pdf',
    sizeBytes: pdf.length,
    sha256: createHash('sha256').update(pdf).digest('hex'),
    turnstileToken: 'test-turnstile-token',
  }).expect(201)
  await client.put(intent.body.uploadUrl).set(web).set('Cookie', cookie)
    .set('Content-Type', 'application/pdf').send(pdf).expect(200)

  const parent = `${base}/${intent.body.documentId}/versions`
  const previousPilot = process.env.MEDTENDER_PILOT
  const previousScanner = process.env.CLAMAV_HOST
  try {
    process.env.MEDTENDER_PILOT = '1'
    delete process.env.CLAMAV_HOST
    await client.post(`${parent}/1/complete`).set(web).set('Cookie', cookie).send({}).expect(503)
    expect(await admin.documentParseJob.count({ where: { version: { documentId: intent.body.documentId } } })).toBe(0)
  } finally {
    if (previousPilot === undefined) delete process.env.MEDTENDER_PILOT
    else process.env.MEDTENDER_PILOT = previousPilot
    if (previousScanner === undefined) delete process.env.CLAMAV_HOST
    else process.env.CLAMAV_HOST = previousScanner
  }
  const complete = () => client.post(`${parent}/1/complete`).set(web).set('Cookie', cookie).send({}).expect(201)
  const [first, second] = await Promise.all([complete(), complete()])
  const version = first.body.latestVersion.id
  expect(first.body.latestVersion).toMatchObject({ status: 'DRAFT', parseStatus: 'QUEUED' })
  expect(second.body.latestVersion.id).toBe(version)
  expect(await admin.documentParseJob.count({ where: { versionId: version } })).toBe(1)

  const sourcesUrl = `${parent}/${version}/sources`
  await client.get(sourcesUrl).set('Cookie', cookie).expect(409)

  for (let i = 0; i < 2; i++) {
    const worker = new ParseDocumentStage()
    stages.push(worker)
    worker.onApplicationBootstrap()
  }
  await waitFor(async () => (await admin.documentParseJob.findUnique({
    where: { versionId: version },
  }))?.status === 'READY', 'Worker did not persist parse result')

  const parsed = await client.get(sourcesUrl + '?unit=0').set('Cookie', cookie).expect(200)
  expect(parsed.body).toMatchObject({
    versionId: version, parserVersion: 1, nextAfter: null,
    chunks: [{ text: 'Monitor requires 12 channels.', locator: { kind: 'pdf', pageIndex: 0 } }],
  })
  expect(await admin.documentParseJob.findUnique({ where: { versionId: version } }))
    .toMatchObject({ attempts: 1, leaseToken: null })

  const image = await client.get(`${parent}/${version}/pdf-pages/0`).set('Cookie', cookie)
    .expect('Content-Type', /image\/png/).expect(200)
  expect(image.body.subarray(0, 4)).toEqual(Buffer.from([137, 80, 78, 71]))
  await client.get(sourcesUrl.replace(slug, otherSlug)).set('Cookie', cookie).expect(404)
  await client.get(sourcesUrl).expect(401)
  await client.get(sourcesUrl + '?unit=999').set('Cookie', cookie).expect(400)

  const link = await client.post(`${parent}/${version}/download-link`).set(web).set('Cookie', cookie)
    .send({}).expect(201)
  await client.get(link.body.downloadUrl).expect(401)
  await client.get(link.body.downloadUrl).set('Cookie', cookie).expect('Content-Disposition', /attachment/).expect(200)
  await client.get(link.body.downloadUrl).set('Cookie', cookie).expect(403)
}, 40_000)
