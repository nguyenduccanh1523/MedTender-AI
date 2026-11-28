import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { INestApplication } from '@nestjs/common'
import request from 'supertest'

import { localTestDatabaseUrl } from '../../../database/test-database-url'
import { ExtractRequirementsStage } from '../../../worker/src/stages/extract-requirements.stage'
import { createApp } from '../../src/bootstrap'
import { createPrismaClient } from '../../src/database/prisma-client'

const runId = randomUUID()
const email = `extract-user-${runId}@example.test`
const slug = `extraction-${runId}`
const otherSlug = `other-extraction-${runId}`
const admin = createPrismaClient(localTestDatabaseUrl('TEST_DATABASE_MIGRATION_URL'))
const web = { 'x-medtender-request': 'web' }
const stages: ExtractRequirementsStage[] = []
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
  vault = await mkdtemp(join(tmpdir(), 'medtender-extraction-step7-'))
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
      admin.extractionRun.deleteMany({ where: { organizationId } }),
      admin.document.deleteMany({ where: { organizationId } }),
      admin.fileAsset.deleteMany({ where: { organizationId } }),
      admin.userPolicyConsent.deleteMany({ where: { organizationId } }),
      admin.tender.deleteMany({ where: { organizationId } }),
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

it('pins version and scope, confirms Excel rows, deduplicates work, and preserves source after correction', async () => {
  const client = request(app.getHttpServer())
  const registered = await client.post('/api/v1/auth/register').set(web)
    .send({ name: 'Analyst Tester', email, password: 'ExamplePass2026!' }).expect(201)
  const cookies: unknown = registered.headers['set-cookie']
  if (!Array.isArray(cookies)) throw new Error('Expected session cookies')
  const cookie = cookies.map((value: string) => value.split(';', 1)[0]).join('; ')
  const userId = String(registered.body.id)
  const org = await admin.organization.create({ data: { name: 'Extraction Test', slug } })
  const other = await admin.organization.create({ data: { name: 'Other Extraction Test', slug: otherSlug } })
  await admin.organizationMembership.createMany({ data: [
    { organizationId: org.id, userId, role: 'ANALYST' },
    { organizationId: other.id, userId, role: 'ANALYST' },
  ] })
  const organizationId = org.id
  const tender = await admin.tender.create({ data: {
    organizationId, title: 'Tender Test', procurementStage: 'RFQ', createdByUserId: userId,
  } })
  const lot = await admin.tenderLot.create({ data: { organizationId, tenderId: tender.id, name: 'Lot A', code: 'A' } })
  const otherLot = await admin.tenderLot.create({ data: { organizationId, tenderId: tender.id, name: 'Lot B', code: 'B' } })
  const foreignItem = await admin.tenderItem.create({ data: {
    organizationId, lotId: otherLot.id, name: 'Other monitor', itemNo: '1', quantity: 1, unit: 'cái',
  } })
  const doc = await admin.document.create({ data: {
    organizationId, tenderId: tender.id, title: 'Fixture Excel', createdByUserId: userId,
  } })

  async function version(versionNumber: number, data: Record<string, string>) {
    const file = await admin.fileAsset.create({ data: {
      id: randomUUID(), organizationId, createdByUserId: userId, bucket: 'test', objectKey: randomUUID(),
      originalFilename: 'fixture.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      sizeBytes: 10, sha256: createHash('sha256').update(String(versionNumber)).digest('hex'),
      scanStatus: 'CLEAN', uploadTokenHash: randomUUID(), expiresAt: new Date(), consumedAt: new Date(),
    } })
    const source = await admin.documentVersion.create({ data: {
      organizationId, documentId: doc.id, createdByUserId: userId, fileAssetId: file.id, versionNumber,
      versionLabel: `v${versionNumber}`, status: 'READY', rightsConfirmed: true,
    } })
    await admin.documentParseJob.create({ data: {
      versionId: source.id, organizationId, status: 'READY', parserVersion: 1, flags: [],
      units: [{ label: 'Kỹ thuật', method: 'STRUCTURED', flags: [] }],
    } })
    await admin.documentParseChunk.createMany({ data: Object.entries(data).map(([range, text], ordinal) => ({
      versionId: source.id, organizationId, ordinal, unitIndex: 0, text, locator: { kind: 'xlsx', sheet: 'Kỹ thuật', range },
    })) })
    return source.id
  }
  const firstText = 'Bắt buộc điện áp ≥ 100 V và tần số ≥ 50 Hz'
  const secondText = 'Bắt buộc độ phân giải ≥ 12 mm'
  const versionId = await version(1, {
    A2: '10', B2: 'Monitor', C2: '2', D2: 'cái', E2: secondText,
    A3: '2', B3: 'Nguồn điện', C3: '3', D3: 'bộ', E3: firstText,
  })
  const latest = await version(2, { A1: 'Bắt buộc điện áp ≥ 999 V' })
  const endpoint = `/api/v1/organizations/${slug}/tenders/${tender.id}/extractions`
  const post = (path: string, data: unknown) => client.post(endpoint + path).set(web).set('Cookie', cookie).send(data as object)
  const get = (path: string) => client.get(endpoint + path).set('Cookie', cookie)
  const scoped = { lotId: lot.id, versionId }
  await post('', { ...scoped, itemId: foreignItem.id }).expect(400)
  await post('', { ...scoped, lotId: randomUUID() }).expect(404)
  await post('', { ...scoped, versionId: randomUUID() }).expect(404)

  const config = { ...scoped, mapping: {
    unitIndex: 0, firstRow: 2, itemNo: 'A', name: 'B', quantity: 'C', unit: 'D', requirement: 'E',
  } }
  const preview = await post('/mapping-preview', config).expect(201)
  expect(preview.body.rows.map((row: { itemNo: string }) => row.itemNo)).toEqual(['10', '2'])
  expect(await admin.tenderItem.count({ where: { lotId: lot.id } })).toBe(0)
  await post('', { ...config, previewHash: 'stale' }).expect(409)
  const input = { ...config, previewHash: preview.body.previewHash }
  const [first, duplicate] = await Promise.all([post('', input).expect(201), post('', input).expect(201)])
  expect(first.body.id).toBe(duplicate.body.id)
  expect(await admin.tenderItem.count({ where: { lotId: lot.id } })).toBe(2)

  const globalRun = await post('', { ...scoped, versionId: latest, itemId: null }).expect(201)
  const runId = String(first.body.id)
  for (let i = 0; i < 2; i++) {
    const worker = new ExtractRequirementsStage()
    stages.push(worker)
    worker.onApplicationBootstrap()
  }
  await waitFor(async () => await admin.extractionRun.count({
    where: { id: { in: [runId, globalRun.body.id] }, status: 'COMPLETED' },
  }) === 2, 'Extraction worker did not finish both jobs')

  const detail = await get('/' + runId).expect(200)
  expect(detail.body).toMatchObject({ versionId, versionLabel: 'v1', status: 'COMPLETED', total: 2 })
  expect(detail.body.requirements.map((row: { itemNo: string }) => row.itemNo)).toEqual(['2', '10'])
  const requirement = detail.body.requirements[0]
  expect(requirement).toMatchObject({ scope: 'ITEM', rawText: firstText, sources: [{ versionId, ordinal: 9, locator: { range: 'E3' } }] })
  expect(requirement.original.logic).toBe('AND')
  const globalDetail = await get('/' + globalRun.body.id).expect(200)
  expect(globalDetail.body.requirements[0]).toMatchObject({ scope: 'LOT_GLOBAL', itemId: null })
  const change = { baseRevision: 0, reason: 'Đọc lại ngưỡng ở E3', rule: {
    ...requirement.current, conditions: [
      { ...requirement.current.conditions[0], expected: '110' }, requirement.current.conditions[1],
    ],
  } }
  const correctionUrl = `/${runId}/requirements/${requirement.id}/corrections`
  await Promise.all([post(correctionUrl, change), post(correctionUrl, change)])
    .then(results => expect(results.map(res => res.status).sort()).toEqual([201, 409]))
  const updated = await get('/' + runId).expect(200)
  expect(updated.body.requirements[0]).toMatchObject({
    rawText: firstText, sources: requirement.sources, original: requirement.original, current: change.rule, revision: 1,
  })
  const history = await get(correctionUrl).expect(200)
  expect(history.body).toHaveLength(1)
  await client.get(endpoint.replace(slug, otherSlug) + '/' + runId).set('Cookie', cookie).expect(404)
  await admin.organizationMembership.update({
    where: { organizationId_userId: { organizationId, userId } }, data: { role: 'VIEWER' },
  })
  await get('/' + runId).expect(200)
  await post(correctionUrl, change).expect(403)
  await admin.document.update({ where: { id: doc.id }, data: { classification: 'RESTRICTED' } })
  await get('/' + runId).expect(404)
  await admin.organizationMembership.update({
    where: { organizationId_userId: { organizationId, userId } }, data: { role: 'OWNER' },
  })
  await client.delete(`/api/v1/organizations/${slug}/documents/${doc.id}`).set(web).set('Cookie', cookie).expect(409)
}, 45_000)
