import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { INestApplication } from '@nestjs/common'
import { Queue, Worker } from 'bullmq'
import request from 'supertest'
import { localTestDatabaseUrl } from '../../../database/test-database-url'
import { AnalysisOutboxRelay } from '../../../worker/src/orchestrators/analysis-outbox'
import { AnalysisJobProcessor } from '../../../worker/src/orchestrators/analysis-processor'
import { ReportProcessor } from '../../../worker/src/processors/report-export.processor'
import { ObjectStorageService } from '../../src/integrations/object-storage/object-storage.service'
import type { MembershipRole } from '../../src/database/generated/client'
import { lockAnalysisRun } from '../../src/modules/reviews/review-domain'
import { AnalysisStore, type AnalysisDispatch } from '../../../worker/src/orchestrators/analysis-store'
import { MatchingStage } from '../../../worker/src/stages/matching.stage'
import { createQueueConnection } from '../../../worker/src/queues/queue-connection'
import { createApp } from '../../src/bootstrap'
import { createPrismaClient } from '../../src/database/prisma-client'
import { analysisHash } from '../../src/modules/analysis/analysis-domain'

const suffix = randomUUID()
const slug = `analysis-${suffix}`
const otherSlug = `other-analysis-${suffix}`
const email = `${slug}@example.test`
const root = `/api/v1/organizations/${slug}`
const web = { 'x-medtender-request': 'web' }
const admin = createPrismaClient(localTestDatabaseUrl('TEST_DATABASE_MIGRATION_URL'))
const database = createPrismaClient(localTestDatabaseUrl('TEST_DATABASE_URL'))
const store = new AnalysisStore(database)
const environment = { DATABASE_URL: process.env.DATABASE_URL, AUTH_JWT_SECRET: process.env.AUTH_JWT_SECRET,
  STORAGE_PROVIDER: process.env.STORAGE_PROVIDER, STORAGE_VAULT_DIR: process.env.STORAGE_VAULT_DIR }
const fixtureEmails = [email]
let storageDirectory: string
let completedRun: string
let completedProduct: string
let otherCandidate: string
let app: INestApplication
let appClosed = false
let fixture: Awaited<ReturnType<typeof setup>>
let cookie: string
let endpoint: string

async function setup(userId: string) {
  const org = await admin.organization.create({ data: { name: 'Analysis Test', slug } })
  const other = await admin.organization.create({ data: { name: 'Other Analysis Test', slug: otherSlug } })
  const organizationId = org.id
  await admin.organizationMembership.createMany({ data: [
    { organizationId, userId, role: 'ANALYST' }, { organizationId: other.id, userId, role: 'ANALYST' },
  ] })
  const tender = await admin.tender.create({ data: {
    organizationId, title: 'Mua sắm máy theo dõi', procurementStage: 'RFQ', createdByUserId: userId,
  } })
  const lot = await admin.tenderLot.create({ data: { organizationId, tenderId: tender.id, name: 'Máy theo dõi', code: 'LOT-01' } })
  const items = await Promise.all(['Monitor', 'Phụ kiện'].map((name, index) => admin.tenderItem.create({ data: {
    organizationId, lotId: lot.id, name, itemNo: String(index + 1), quantity: 1, unit: 'cái',
  } })))
  const document = await admin.document.create({ data: {
    organizationId, tenderId: tender.id, title: 'Yêu cầu kỹ thuật', createdByUserId: userId,
  } })
  const file = await admin.fileAsset.create({ data: {
    id: randomUUID(), organizationId, createdByUserId: userId, bucket: 'test', objectKey: randomUUID(),
    originalFilename: 'fixture.pdf', mimeType: 'application/pdf',
    sizeBytes: 10, sha256: createHash('sha256').update(suffix).digest('hex'),
    scanStatus: 'CLEAN', uploadTokenHash: randomUUID(), expiresAt: new Date(), consumedAt: new Date(),
  } })
  const version = await admin.documentVersion.create({ data: {
    organizationId, documentId: document.id, createdByUserId: userId, fileAssetId: file.id, versionNumber: 1,
    versionLabel: 'v1', status: 'READY', rightsConfirmed: true,
  } })
  await admin.documentParseJob.create({ data: {
    organizationId, versionId: version.id, status: 'READY', parserVersion: 1, units: [], flags: [],
  } })
  const extraction = await admin.extractionRun.create({ data: {
    organizationId, tenderId: tender.id, lotId: lot.id, versionId: version.id, createdByUserId: userId,
    fingerprint: suffix, status: 'COMPLETED', input: { engine: 'fixture' },
  } })
  const requirements = await Promise.all([null, items[0].id, items[1].id, items[1].id].map((tenderItemId, index) =>
    admin.requirement.create({ data: {
      organizationId, extractionRunId: extraction.id, lotId: lot.id, tenderItemId, requirementNo: index + 1,
      scope: tenderItemId ? 'ITEM' : 'LOT_GLOBAL', rawText: `Yêu cầu ${index + 1}`, rule: { expected: index },
    } })))
  const product = await admin.product.create({ data: {
    organizationId, name: 'Compact Monitor', sku: 'MON-12', brand: 'Example', createdByUserId: userId,
  } })
  const publish = (versionNumber: number) => admin.productVersion.create({ data: {
    organizationId, productId: product.id, modelCode: 'M12', versionLabel: `v${versionNumber}`, versionNumber,
    status: 'PUBLISHED', fingerprint: randomUUID(), createdByUserId: userId, publishedAt: new Date(),
  } })
  const initial = await publish(1)
  const second = await publish(2)
  await admin.productSpecification.create({ data: {
    organizationId, productVersionId: initial.id, specKey: 'Điện áp', specValue: '110', unit: 'V',
    sourceLabel: 'Trang 1', sourceQuote: 'Nguồn 110 V', documentVersionId: version.id,
  } })
  return { userId, organizationId, tender, lot, items, requirements, extraction, initial, second, document, version, publish }
}

beforeAll(async () => {
  process.env.DATABASE_URL = localTestDatabaseUrl('TEST_DATABASE_URL')
  process.env.AUTH_JWT_SECRET = randomBytes(32).toString('hex')
  storageDirectory = await mkdtemp(join(tmpdir(), 'medtender-test-reports-'))
  process.env.STORAGE_PROVIDER = 'local'
  process.env.STORAGE_VAULT_DIR = storageDirectory
  app = await createApp({ logger: false })
  await app.listen(0, '127.0.0.1')
  const registered = await request(app.getHttpServer()).post('/api/v1/auth/register').set(web)
    .send({ name: 'Analyst Tester', email, password: 'ExamplePass2026!' }).expect(201)
  const cookies: unknown = registered.headers['set-cookie']
  if (!Array.isArray(cookies)) throw new Error('Expected session cookies')
  cookie = cookies.map((value: string) => value.split(';', 1)[0]).join('; ')
  fixture = await setup(String(registered.body.id))
  endpoint = `${root}/tenders/${fixture.tender.id}/analyses`
}, 20_000)

afterAll(async () => {
  try {
    if (!appClosed) await app?.close()
    const orgs = await admin.organization.findMany({ where: { slug: { in: [slug, otherSlug] } } })
    const organizationId = { in: orgs.map(org => org.id) }
    await admin.$transaction([
      admin.reportExport.deleteMany({ where: { organizationId } }),
      admin.analysisReviewEvent.deleteMany({ where: { organizationId } }),
      admin.analysisMatch.deleteMany({ where: { organizationId } }),
      admin.tenderAuditLog.deleteMany({ where: { organizationId } }),
      admin.analysisOutbox.deleteMany({ where: { organizationId } }),
      admin.analysisJob.deleteMany({ where: { organizationId } }),
      admin.analysisRequestKey.deleteMany({ where: { organizationId } }),
      admin.analysisInputDocument.deleteMany({ where: { organizationId } }),
      admin.analysisCandidate.deleteMany({ where: { organizationId } }),
      admin.analysisRun.deleteMany({ where: { organizationId } }),
      admin.extractionRun.deleteMany({ where: { organizationId } }),
      admin.productSpecification.deleteMany({ where: { organizationId } }),
      admin.document.deleteMany({ where: { organizationId } }),
      admin.product.deleteMany({ where: { organizationId } }),
      admin.fileAsset.deleteMany({ where: { organizationId } }),
      admin.userPolicyConsent.deleteMany({ where: { organizationId } }),
      admin.tender.deleteMany({ where: { organizationId } }),
      admin.organizationMembership.deleteMany({ where: { organizationId } }),
      admin.organization.deleteMany({ where: { id: organizationId } }),
      admin.user.deleteMany({ where: { email: { in: fixtureEmails } } }),
    ])
  } finally {
    for (const [key, value] of Object.entries(environment)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    if (storageDirectory) await rm(storageDirectory, { recursive: true, force: true })
    await Promise.all([admin.$disconnect(), database.$disconnect()])
  }
}, 20_000)

const get = (path: string) => request(app.getHttpServer()).get(path).set('Cookie', cookie)
const post = (path: string, body = {}, key = randomUUID()) =>
  request(app.getHttpServer()).post(path).set(web).set('Cookie', cookie).set('Idempotency-Key', key).send(body)

function inputFor(productVersionIds: string[], itemIndex = 0) {
  return { lotId: fixture.lot.id, extractionRunId: fixture.extraction.id,
    candidates: productVersionIds.map(productVersionId => ({ productVersionId, itemId: fixture.items[itemIndex].id })) }
}

async function createRun() {
  const input = inputFor([fixture.second.id])
  const preview = await post(endpoint + '/preview', input).expect(200)
  return (await post(endpoint, { ...input, previewHash: preview.body.previewHash }).expect(200)).body as {
    id: string; job: { id: string }
  }
}

async function waitFor(predicate: () => Promise<boolean>) {
  for (let i = 0; i < 75; i++) {
    if (await predicate()) return
    await delay(80)
  }
  throw new Error('Timed out waiting for worker')
}

it('counts shared requirements once per candidate, deduplicates requests and pins the version and correction', async () => {
  const options = await get(`${endpoint}/options?lotId=${fixture.lot.id}&q=MON-12`).expect(200)
  expect(options.body.checklists).toHaveLength(1)
  expect(options.body.versions).toHaveLength(2)
  const input = inputFor([fixture.initial.id, fixture.second.id])
  const preview = await post(endpoint + '/preview', input).expect(200)
  expect(preview.body).toMatchObject({ pairCount: 4, commonCount: 1, items: [{ requirementCount: 2, candidateCount: 2 }] })
  await post(endpoint + '/preview', { ...input, candidates: [...input.candidates, input.candidates[0]] }).expect(400)

  const requirement = fixture.requirements[1]
  await admin.requirementCorrection.create({ data: {
    organizationId: fixture.organizationId, requirementId: requirement.id, revision: 1,
    rule: { expected: 110 }, reason: 'Read the source again', actorUserId: fixture.userId,
  } })
  await post(endpoint, { ...input, previewHash: preview.body.previewHash }).expect(409)
  const confirmed = await post(endpoint + '/preview', input).expect(200)
  const payload = { ...input, previewHash: confirmed.body.previewHash }
  const key = randomUUID()
  const [first, second] = await Promise.all([
    post(endpoint, payload, key).expect(200),
    post(endpoint, { ...payload, candidates: [...payload.candidates].reverse() }, key).expect(200),
  ])
  expect(first.body.id).toBe(second.body.id)
  const id = String(first.body.id)
  const where = { organizationId: fixture.organizationId }
  expect(await admin.analysisRun.count({ where })).toBe(1)
  expect(await admin.analysisJob.count({ where })).toBe(1)
  expect(await admin.analysisOutbox.count({ where })).toBe(1)
  await post(endpoint, { ...payload, candidates: payload.candidates.slice(1) }, key).expect(409)
  await admin.productVersion.update({ where: { id: fixture.initial.id }, data: { status: 'SUPERSEDED' } })
  await fixture.publish(3)
  await post(endpoint, payload, key).expect(200).expect(res => expect(res.body.id).toBe(id))
  await post(endpoint + '/preview', input).expect(409)
  const stored = await admin.analysisRun.findUniqueOrThrow({ where: { id } })
  expect(stored.snapshot).toMatchObject({
    documents: [{ versionId: fixture.version.id }],
    requirements: [{ revision: 0 }, { revision: 1, rule: { expected: 110 } }],
    products: expect.arrayContaining([expect.objectContaining({ id: fixture.initial.id, versionLabel: 'v1' })]),
  })
  expect(analysisHash(stored.snapshot)).toEqual(stored.snapshotHash)
  await get(`${endpoint.replace(slug, otherSlug)}/${id}`).expect(404)
  await get(`${root.replace(slug, otherSlug)}/jobs/${first.body.job.id}`).expect(404)
  await get(`${endpoint}/${id}`).expect(200).expect(res => {
    expect(res.body).not.toHaveProperty('snapshot')
    expect(res.body.items[0].candidateVersions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: fixture.initial.id, versionLabel: 'v1' }),
    ]))
  })

  const roleKey = { organizationId_userId: { ...where, userId: fixture.userId } }
  try {
    await admin.organizationMembership.update({ where: roleKey, data: { role: 'VIEWER' } })
    await post(endpoint + '/preview', input).expect(403)
    await post(`${root}/jobs/${first.body.job.id}/cancel`).expect(403)
    await get(`${endpoint}/${id}`).expect(200)
    await admin.document.update({ where: { id: fixture.document.id }, data: { classification: 'RESTRICTED' } })
    await get(`${endpoint}/${id}`).expect(404)
    await get(`${root}/analysis-dashboard`).expect(200).expect(res => expect(res.body.runs).toBe(0))
  } finally {
    await admin.organizationMembership.update({ where: roleKey, data: { role: 'ANALYST' } })
    await admin.document.update({ where: { id: fixture.document.id }, data: { classification: 'INTERNAL' } })
  }
  await post(`${root}/jobs/${first.body.job.id}/cancel`).expect(200)
})

it('delivers through BullMQ after an unavailable publisher and ignores duplicate delivery', async () => {
  const run = await createRun()
  let dispatch: AnalysisDispatch | undefined
  const unavailable = new AnalysisOutboxRelay(store, async value => {
    if (value.jobId === run.job.id) dispatch = value
    throw new Error('Redis unavailable')
  })
  await unavailable.dispatchOnce()
  expect(dispatch?.attempt).toBe(1)
  const outbox = await admin.analysisOutbox.findUniqueOrThrow({ where: { jobId: run.job.id } })
  expect(outbox.sentAt).toBeNull()
  expect(outbox.leaseToken).toBeNull()
  await get(`${root}/jobs/${run.job.id}`).expect(200).expect(res => expect(res.body.status).toBe('QUEUED'))

  const redis = createQueueConnection(process.env.REDIS_URL)
  const name = `analysis-test-${suffix}`
  const queue = new Queue<AnalysisDispatch>(name, { connection: redis })
  const processor = new AnalysisJobProcessor(store)
  const worker = new Worker<AnalysisDispatch>(name, job => processor.process(job.data), { connection: redis })
  try {
    await worker.waitUntilReady()
    await admin.analysisOutbox.update({ where: { jobId: run.job.id }, data: { availableAt: new Date(0) } })
    const relay = new AnalysisOutboxRelay(store, payload => queue.add('prepare-pairs', payload, { jobId: `${payload.jobId}-${payload.attempt}` }))
    await relay.dispatchOnce()
    await waitFor(async () => (await admin.analysisJob.findUnique({ where: { id: run.job.id } }))?.status === 'READY')
    await processor.process(dispatch!)
    const job = await admin.analysisJob.findUniqueOrThrow({ where: { id: run.job.id } })
    expect(job).toMatchObject({ status: 'READY', attempts: 1, manifest: { schemaVersion: 1, pairCount: 2 } })
  } finally {
    await worker.close()
    await queue.obliterate({ force: true }).finally(() => queue.close())
    redis.disconnect()
  }
}, 15_000)

it('honors runtime cancellation at the commit checkpoint and retries a transient error', async () => {
  const run = await createRun()
  let enterStage!: () => void
  let releaseStage!: () => void
  const started = new Promise<void>(resolve => { enterStage = resolve })
  const released = new Promise<void>(resolve => { releaseStage = resolve })
  const processor = new AnalysisJobProcessor(store, async () => {
    enterStage()
    await released
    return { schemaVersion: 1, pairCount: 2, itemGroups: [] }
  })
  const processing = processor.process({ jobId: run.job.id, organizationId: fixture.organizationId, attempt: 1 })
  try {
    await Promise.race([started, processing.then(() => { throw new Error('Worker did not claim job') })])
    await post(`${root}/jobs/${run.job.id}/cancel`).expect(200).expect(res =>
      expect(res.body).toMatchObject({ status: 'RUNNING', stage: 'PREPARING_PAIRS', cancelRequested: true }))
  } finally {
    releaseStage()
    await processing
  }
  expect(await admin.analysisJob.findUniqueOrThrow({ where: { id: run.job.id } }))
    .toMatchObject({ status: 'CANCELLED', manifest: null, attempts: 1 })

  const retried = await createRun()
  const dispatch = { jobId: retried.job.id, organizationId: fixture.organizationId }
  const failing = new AnalysisJobProcessor(store, () => { throw new Error('Transient failure') })
  await failing.process({ ...dispatch, attempt: 1 })
  expect(await admin.analysisJob.findUniqueOrThrow({ where: { id: retried.job.id } }))
    .toMatchObject({ status: 'QUEUED', manifest: null, attempts: 1 })
  await admin.analysisJob.update({ where: { id: retried.job.id }, data: { availableAt: new Date(0) } })
  await new AnalysisJobProcessor(store).process({ ...dispatch, attempt: 2 })
  await get(`${root}/jobs/${retried.job.id}`).expect(200).expect(res =>
    expect(res.body).toMatchObject({ status: 'READY', stage: 'READY', attempts: 2 }))
})

async function setupMatching() {
  const { organizationId, userId, lot, extraction } = fixture
  const locator = { kind: 'pdf', pageIndex: 0, bbox: [0, 0, 1, 1] }
  const units = [{ label: 'Trang 1', method: 'TEXT', flags: [] }]
  await admin.documentParseJob.update({ where: { versionId: fixture.version.id }, data: { units } })
  await admin.documentVersion.update({ where: { id: fixture.version.id }, data: {
    rightsConfirmedAt: new Date(), acceptedAiNoticeVersion: 'ai-test-v1',
  } })
  const rules = [
    { attr: 'Điện áp', expected: '200', unit: 'V' }, { attr: 'Chiều dài', expected: '30', unit: 'mm' },
    { attr: 'Bảo hành', expected: '24', unit: 'tháng' },
    ...Array.from({ length: 11 }, (_, index) => ({ attr: `Thông số ${index + 1}`, expected: '20', unit: 'mm' })),
  ]
  for (const [index, condition] of rules.entries()) {
    const rawText = `${condition.attr} tối thiểu ${condition.expected} ${condition.unit}`
    const rule = { logic: 'SINGLE', mandatory: true, flags: [], conditions: [
      { attribute: condition.attr, operator: 'GTE', expected: condition.expected, unit: condition.unit, qualifiers: '' },
    ] }
    const unchanged = fixture.requirements[index]
    const data = { rawText, rule }
    const requirement = index < 2
      ? await admin.requirement.update({ where: { id: unchanged.id }, data })
      : await admin.requirement.create({ data: { ...data, organizationId, scope: 'ITEM',
        extractionRunId: extraction.id, lotId: lot.id, tenderItemId: fixture.items[0].id, requirementNo: index + 3 } })
    await admin.documentParseChunk.create({ data: { organizationId, versionId: fixture.version.id,
      ordinal: index, unitIndex: 0, text: rawText, locator } })
    await admin.requirementSource.create({ data: { organizationId, versionId: fixture.version.id, ordinal: index,
      requirementId: requirement.id, extractionRunId: extraction.id } })
  }
  await admin.requirementCorrection.deleteMany({ where: { requirementId: fixture.requirements[1].id } })
  async function attach(versionNumber: number, voltage: string) {
    const version = await fixture.publish(versionNumber)
    const doc = await admin.document.create({ data: { organizationId, productId: version.productId,
      title: `Brochure M12 (${versionNumber})`, documentType: 'CATALOG_EVIDENCE', createdByUserId: userId } })
    const asset = await admin.fileAsset.create({ data: {
      id: randomUUID(), organizationId, createdByUserId: userId, bucket: 'test', objectKey: randomUUID(),
      originalFilename: 'brochure.pdf', mimeType: 'application/pdf', sizeBytes: 10,
      sha256: createHash('sha256').update(suffix + voltage).digest('hex'), scanStatus: 'CLEAN',
      uploadTokenHash: randomUUID(), expiresAt: new Date(), consumedAt: new Date(),
    } })
    const source = await admin.documentVersion.create({ data: { organizationId, documentId: doc.id,
      createdByUserId: userId, fileAssetId: asset.id, versionNumber: 1, versionLabel: 'v1', status: 'READY',
      rightsConfirmed: true, rightsConfirmedAt: new Date(), acceptedAiNoticeVersion: 'ai-test-v1' } })
    await admin.documentParseJob.create({ data: {
      organizationId, versionId: source.id, status: 'READY', parserVersion: 1, units, flags: [],
    } })
    const quote = `Điện áp: ${voltage} V`
    await admin.documentParseChunk.create({ data: { versionId: source.id, organizationId, unitIndex: 0, ordinal: 0,
      text: `Model: M12 | ${quote}`, locator } })
    await admin.productSpecification.create({ data: { organizationId, productVersionId: version.id,
      sourceLabel: 'Trang 1', specKey: 'Điện áp', specValue: voltage, unit: 'V',
      sourceQuote: quote, documentVersionId: source.id } })
    return { id: version.id, source: source.id }
  }
  return { passing: await attach(4, '220'), failing: await attach(5, '180') }
}

it('runs the real FastAPI matcher through BullMQ and returns grounded, scoped results with cursor pagination', async () => {
  const { passing, failing } = await setupMatching()
  const organizationId = fixture.organizationId
  const changedPolicy = (value: string) => admin.organization.update({ where: { id: organizationId },
    data: { settings: { defaultDataClassification: 'INTERNAL', externalAiPolicy: value } } })
  await changedPolicy('INTERNAL_ONLY')
  const input = inputFor([passing.id, failing.id])
  const preview = await post(endpoint + '/preview', input).expect(200)
  expect(preview.body.pairCount).toBe(28)
  const run = (await post(endpoint, { ...input, previewHash: preview.body.previewHash }).expect(200)).body
  await get(`${endpoint}/${run.id}/matches`).expect(409)
  await changedPolicy('OFF')
  const socket = createServer()
  await new Promise<void>(done => socket.listen(0, '127.0.0.1', done))
  const address = socket.address()
  await new Promise<void>(done => socket.close(() => done()))
  if (!address || typeof address === 'string') throw Error('Expected local port')
  const origin = `http://127.0.0.1:${address.port}`
  const old = { DOCUMENT_PARSER_ORIGIN: process.env.DOCUMENT_PARSER_ORIGIN, DOCUMENT_PARSER_TOKEN: process.env.DOCUMENT_PARSER_TOKEN }
  const token = randomBytes(32).toString('hex')
  process.env.DOCUMENT_PARSER_ORIGIN = origin
  process.env.DOCUMENT_PARSER_TOKEN = token
  const server = spawn('.venv/bin/python', ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(address.port)], {
    cwd: resolve(__dirname, '../../../../ai'),
    env: { PATH: process.env.PATH, DOCUMENT_PARSER_TOKEN: token }, stdio: 'ignore',
  })
  const queueName = `step9-test-${suffix}`
  const redis = createQueueConnection(process.env.REDIS_URL)
  const queue = new Queue<AnalysisDispatch>(queueName, { connection: redis })
  const processor = new AnalysisJobProcessor(store, undefined, new MatchingStage(store))
  const worker = new Worker<AnalysisDispatch>(queueName, job => processor.process(job.data), { connection: redis })
  try {
    await waitFor(async () => (await fetch(origin + '/internal/v1/health/live').catch(() => null))?.ok ?? false)
    await worker.waitUntilReady()
    const relay = new AnalysisOutboxRelay(store, payload => queue.add('match-pairs', payload,
      { jobId: `${payload.jobId}-${payload.attempt}` }))
    await relay.dispatchOnce()
    await waitFor(async () => {
      const job = await admin.analysisJob.findUniqueOrThrow({ where: { id: run.job.id } })
      if (job.status === 'FAILED' || job.errorCode) throw new Error(`Step 09 worker returned ${job.status}: ${job.errorCode}`)
      return job.status === 'REVIEW_REQUIRED'
    })
    await processor.process({ jobId: run.job.id, organizationId, attempt: 1 })
    expect(await admin.analysisMatch.count({ where: { runId: run.id } })).toBe(28)
    completedRun = String(run.id)
    completedProduct = passing.id
    otherCandidate = failing.id

    await get(`${root}/jobs/${run.job.id}`).expect(200).expect(res => expect(res.body)
      .toMatchObject({ status: 'REVIEW_REQUIRED', stage: 'REVIEW_REQUIRED', completedPairs: 28, attempts: 1 }))

    const first = await get(`${endpoint}/${run.id}/matches`).expect(200)
    expect(first.body).toMatchObject({ nextCursor: 25, total: 28, summary: {
      PASS: 1, FAIL: 1, UNKNOWN: 24, NEEDS_REVIEW: 2, externalPolicy: 'POLICY_BLOCKED_EXTERNAL_AI',
    } })
    const final = await get(`${endpoint}/${run.id}/matches?after=25`).expect(200)
    expect(final.body.rows).toHaveLength(3)
    expect([...first.body.rows, ...final.body.rows].every(row => row.itemId === fixture.items[0].id)).toBe(true)
    const pass = await get(`${endpoint}/${run.id}/matches?status=PASS`).expect(200)
    expect(pass.body.rows).toMatchObject([{
      status: 'PASS', productVersionId: passing.id, productEvidence: [{ versionId: passing.source,
        locator: { kind: 'pdf', pageIndex: 0 }, quote: 'Điện áp: 220 V' }],
      requirementEvidence: [{ versionId: fixture.version.id, ordinal: 0 }],
      trace: [{ comparison: '220 ≥ 200 V' }],
    }])
    const fail = await get(`${endpoint}/${run.id}/matches?status=FAIL&productVersionId=${failing.id}`).expect(200)
    expect(fail.body.rows).toMatchObject([{ status: 'FAIL', trace: [{ comparison: '180 ≥ 200 V' }] }])
    await get(`${endpoint.replace(slug, otherSlug)}/${run.id}/matches`).expect(404)

    const cancelled = (await post(endpoint, { ...input, previewHash: preview.body.previewHash }).expect(409)).body
    expect(cancelled.message).toBeDefined()
    const fresh = await post(endpoint + '/preview', input).expect(200)
    const cancelRun = (await post(endpoint, { ...input, previewHash: fresh.body.previewHash }).expect(200)).body
    let reached!: () => void
    let release!: () => void
    const reachedBatch = new Promise<void>(done => { reached = done })
    const released = new Promise<void>(done => { release = done })
    const paused = new AnalysisJobProcessor(store, undefined, new MatchingStage(store, async batch => {
      reached()
      await released
      return batch.pairs.map(pair => ({ position: pair.position, status: 'UNKNOWN', reason: 'NO_EVIDENCE', trace: [] }))
    }))
    const active = paused.process({ jobId: cancelRun.job.id, organizationId, attempt: 1 })
    try {
      await Promise.race([active.then(() => { throw new Error('Matching did not start') }), reachedBatch])
      await post(`${root}/jobs/${cancelRun.job.id}/cancel`).expect(200)
    } finally {
      release()
      await active
    }
    expect(await admin.analysisMatch.count({ where: { runId: cancelRun.id } })).toBe(0)
    await get(`${root}/jobs/${cancelRun.job.id}`).expect(200)
      .expect(res => expect(res.body.status).toBe('CANCELLED'))
  } finally {
    server.kill()
    await worker.close()
    await queue.obliterate({ force: true }).finally(() => queue.close())
    redis.disconnect()
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}, 30_000)

type Actor = { id: string; cookie: string }

async function actor(name: string, role: MembershipRole): Promise<Actor> {
  const address = `${name.toLowerCase()}-${email}`
  fixtureEmails.push(address)
  const registered = await request(app.getHttpServer()).post('/api/v1/auth/register').set(web)
    .send({ email: address, name, password: 'ExamplePass2026!' }).expect(201)
  const id = String(registered.body.id)
  const sessions: unknown = registered.headers['set-cookie']
  if (!Array.isArray(sessions)) throw new Error('Session cookies are missing')
  await admin.organizationMembership.create({ data: { organizationId: fixture.organizationId, userId: id, role } })
  return { id, cookie: sessions.map((value: string) => value.split(';', 1)[0]).join('; ') }
}

function actorPost(identity: Actor, path: string, body = {}) {
  return request(app.getHttpServer()).post(path).set(web).set('Cookie', identity.cookie).send(body)
}

function changeRole(userId: string, role: MembershipRole) {
  return admin.organizationMembership.update({
    where: { organizationId_userId: { organizationId: fixture.organizationId, userId } }, data: { role },
  })
}

async function withReportRenderer<T>(operation: () => Promise<T>) {
  const socket = createServer()
  await new Promise<void>(done => socket.listen(0, '127.0.0.1', done))
  const address = socket.address()
  await new Promise<void>(done => socket.close(() => done()))
  if (!address || typeof address === 'string') throw Error('Expected local port')
  const old = { DOCUMENT_PARSER_ORIGIN: process.env.DOCUMENT_PARSER_ORIGIN, DOCUMENT_PARSER_TOKEN: process.env.DOCUMENT_PARSER_TOKEN }
  const token = randomBytes(32).toString('hex')
  const origin = `http://127.0.0.1:${address.port}`
  process.env.DOCUMENT_PARSER_ORIGIN = origin
  process.env.DOCUMENT_PARSER_TOKEN = token
  const server = spawn('.venv/bin/python', ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(address.port)], {
    cwd: resolve(__dirname, '../../../../ai'),
    env: { PATH: process.env.PATH, DOCUMENT_PARSER_TOKEN: token }, stdio: 'ignore',
  })
  try {
    await waitFor(async () => (await fetch(origin + '/internal/v1/health/live').catch(() => null))?.ok ?? false)
    return await operation()
  } finally {
    server.kill()
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

it('enforces independent review at commit and exports reproducible private XLSX and PDF files', async () => {
  const [manager, editor, first, second] = await Promise.all([
    actor('Manager', 'BID_MANAGER'), actor('Editor', 'REVIEWER'),
    actor('ReviewerA', 'REVIEWER'), actor('ReviewerB', 'REVIEWER'),
  ])
  const scope = `${endpoint}/${completedRun}`
  const exportsPath = scope + '/exports'
  const reviewsPath = scope + '/reviews'
  const approval = { decision: 'APPROVE', reviewRevision: 2 }
  await actorPost(manager, exportsPath, { format: 'PDF', kind: 'APPROVED' }).expect(409)
  const draft = await post(exportsPath, { format: 'PDF', kind: 'DRAFT' }).expect(200)
  await actorPost(first, reviewsPath, approval).expect(409)
  await actorPost(manager, scope + '/submit-review', { reason: 'Đề nghị kiểm tra cả bốn trạng thái.' }).expect(200)
  const queue = await request(app.getHttpServer()).get(root + '/review-queue').set('Cookie', first.cookie).expect(200)
  expect(queue.body).toEqual([expect.objectContaining({ runId: completedRun, submittedBy: 'Manager' })])
  await changeRole(fixture.userId, 'REVIEWER')
  try {
    await post(reviewsPath, { ...approval, reviewRevision: 1 }).expect(403)
  } finally {
    await changeRole(fixture.userId, 'ANALYST')
  }
  await changeRole(manager.id, 'REVIEWER')
  try {
    await actorPost(manager, reviewsPath, { ...approval, reviewRevision: 1 }).expect(403)
  } finally {
    await changeRole(manager.id, 'BID_MANAGER')
  }
  const response = await get(`${scope}/matches?status=FAIL`).expect(200)
  const result = response.body.rows[0]
  const source = result.productEvidence[0]
  const override = { position: result.position, status: 'NEEDS_REVIEW', reason: 'Kiểm tra lại nguồn Điện áp',
    evidence: { kind: 'PRODUCT', versionId: source.versionId, ordinal: source.ordinal } }
  await actorPost(editor, scope + '/review-overrides',
    { ...override, evidence: { ...override.evidence, ordinal: 777 } }).expect(400)
  await actorPost(editor, scope + '/review-overrides', override).expect(200)
    .expect(res => expect(res.body).toMatchObject({ canDecide: false, canOverride: true, reviewRevision: 2 }))
  await actorPost(editor, reviewsPath, approval).expect(403)
  await actorPost(first, reviewsPath, { ...approval, reviewRevision: 1 }).expect(409)

  let blockedRequest: Promise<unknown> | undefined
  await admin.$transaction(async tx => {
    await lockAnalysisRun(tx, fixture.organizationId, completedRun)
    blockedRequest = actorPost(first, reviewsPath, approval).expect(403).then(res => res)
    await waitFor(async () => {
      const [waiting] = await tx.$queryRaw<{ count: number }[]>`
        SELECT count(*)::int AS count FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
      `
      return waiting.count > 0
    })
    await tx.organizationMembership.update({
      where: { organizationId_userId: { organizationId: fixture.organizationId, userId: first.id } },
      data: { role: 'VIEWER' },
    })
  }, { timeout: 10_000 })
  await blockedRequest
  await changeRole(first.id, 'REVIEWER')
  const attempted = await Promise.all([actorPost(first, reviewsPath, approval), actorPost(second, reviewsPath, approval)])
  expect(attempted.map(res => res.status).sort()).toEqual([200, 409])
  expect(await admin.analysisReviewEvent.count({ where: { runId: completedRun, action: 'APPROVED' } })).toBe(1)
  await get(`${scope}/matches?status=FAIL`).expect(200).expect(res => {
    expect(res.body.rows[0]).toMatchObject({ status: 'FAIL', review: { status: 'NEEDS_REVIEW', actorName: 'Editor' } })
  })
  await post(exportsPath, { format: 'XLSX', kind: 'APPROVED' }).expect(403)
  const pdf = await actorPost(manager, exportsPath, { format: 'PDF', kind: 'APPROVED' }).expect(200)
  const xlsx = await actorPost(manager, exportsPath, { format: 'XLSX', kind: 'APPROVED' }).expect(200)
  await actorPost(manager, exportsPath, { format: 'XLSX', kind: 'APPROVED' }).expect(200)
    .expect(res => expect(res.body.id).toBe(xlsx.body.id))

  await admin.productVersion.update({ where: { id: completedProduct }, data: { status: 'SUPERSEDED' } })
  await fixture.publish(6)
  await withReportRenderer(async () => {
    const processor = new ReportProcessor(database, new ObjectStorageService())
    await waitFor(async () => {
      await processor.runOnce()
      const ids = [String(pdf.body.id), String(xlsx.body.id), String(draft.body.id)]
      const found = await admin.reportExport.findMany({ where: { id: { in: ids } } })
      const failed = found.find(row => row.status === 'FAILED' || row.errorCode)
      if (failed) throw new Error(`Report ${failed.format} failed: ${failed.errorCode}`)
      return found.length === 3 && found.every(row => row.status === 'READY')
    })
  })

  const origin = await app.getUrl()
  const url = `${origin}${exportsPath}/${xlsx.body.id}/download`
  expect((await fetch(url)).status).toBe(401)
  const foreign = await fetch(url.replace(slug, otherSlug), { headers: { Cookie: cookie } })
  expect(foreign.status).toBe(404)
  const rejected = await fetch(url, { headers: { Cookie: first.cookie } })
  expect(rejected.status).toBe(404)
  const workbook = await fetch(url, { headers: { Cookie: manager.cookie } })
  expect(workbook.status).toBe(200)
  const inspection = spawnSync('.venv/bin/python', ['-c',
    'import io,sys,json,openpyxl; b=openpyxl.load_workbook(io.BytesIO(sys.stdin.buffer.read())); print(json.dumps({"sheets":b.sheetnames,"models":b["Summary"]["B7"].value,"rows":b["Compliance_Matrix"].max_row}))'], {
    cwd: resolve(__dirname, '../../../../ai'), input: Buffer.from(await workbook.arrayBuffer()), encoding: 'utf-8',
  })
  expect(inspection.status).toBe(0)
  expect(JSON.parse(inspection.stdout)).toMatchObject({
    sheets: ['Summary', 'Compliance_Matrix', 'Evidence_Register', 'Exceptions', 'Audit'],
    models: expect.stringContaining('v4'), rows: 32,
  })
  const approvedPdf = await fetch(`${origin}${exportsPath}/${pdf.body.id}/download`, { headers: { Cookie: manager.cookie } })
  expect(approvedPdf.headers.get('content-type')).toBe('application/pdf')
  expect(Buffer.from(await approvedPdf.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-')
  const draftPdf = await fetch(`${origin}${exportsPath}/${draft.body.id}/download`, { headers: { Cookie: cookie } })
  expect(draftPdf.status).toBe(200)
  await draftPdf.body?.cancel()
}, 40_000)

it('keeps the requested-changes run and creates a new linked revision only for changed inputs', async () => {
  const reviewer = await actor('RevisionReviewer', 'REVIEWER')
  const input = inputFor([otherCandidate])
  const preview = await post(endpoint + '/preview', input).expect(200)
  const parent = (await post(endpoint, { ...input, previewHash: preview.body.previewHash }).expect(200)).body
  await withReportRenderer(async () => {
    const processor = new AnalysisJobProcessor(store, undefined, new MatchingStage(store))
    await processor.process({ jobId: parent.job.id, organizationId: fixture.organizationId, attempt: 1 })
  })
  await post(`${endpoint}/${parent.id}/submit-review`).expect(200)
  await actorPost(reviewer, `${endpoint}/${parent.id}/reviews`, { decision: 'REQUEST_CHANGES', reviewRevision: 1 }).expect(400)
  await actorPost(reviewer, `${endpoint}/${parent.id}/reviews`, {
    decision: 'REQUEST_CHANGES', reviewRevision: 1, reason: 'Bổ sung phiên bản có chứng cứ đúng phạm vi.',
  }).expect(200)
  await post(endpoint + '/preview', { ...input, parentRunId: parent.id }).expect(409)
  const next = { ...inputFor([fixture.second.id, otherCandidate]), parentRunId: parent.id }
  const fresh = await post(endpoint + '/preview', next).expect(200)
  const child = await post(endpoint, { ...next, previewHash: fresh.body.previewHash }).expect(200)
  expect(child.body).toMatchObject({ parentRunId: parent.id, job: { status: 'QUEUED' } })
  await get(`${endpoint}/${parent.id}`).expect(200).expect(res =>
    expect(res.body.job.status).toBe('CHANGES_REQUESTED'))
}, 30_000)

it('serves tenant-scoped dashboard events and closes the stream during application shutdown', async () => {
  await get(`${root}/analysis-dashboard`).expect(200).expect(res =>
    expect(res.body).toMatchObject({ tenders: 1, runs: 8, ready: 2, active: 1, pendingReview: 0 }))
  const origin = await app.getUrl()
  const url = `${origin}${root}/analysis-events`
  const unauthenticated = await fetch(url)
  expect(unauthenticated.status).toBe(401)
  await unauthenticated.body?.cancel()
  const response = await fetch(url, { headers: { Cookie: cookie }, signal: AbortSignal.timeout(3_000) })
  expect(response.ok).toBe(true)
  expect(response.headers.get('content-type')).toContain('text/event-stream')
  const reader = response.body!.getReader()
  let shutdown: Promise<void> | undefined
  try {
    let received = ''
    while (!received.includes('data: {}')) {
      const result = await reader.read()
      if (result.done) break
      received += Buffer.from(result.value).toString()
    }
    expect(received).toContain('event: changed')
    shutdown = app.close().then(() => { appClosed = true })
    expect(await reader.read()).toMatchObject({ done: true })
  } finally {
    await reader.cancel()
    await shutdown
  }
}, 10_000)
