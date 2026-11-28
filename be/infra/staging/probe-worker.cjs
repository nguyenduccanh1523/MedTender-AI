const { access } = require('node:fs/promises')
const { constants } = require('node:fs')
const { createPrismaClient } = require('./worker/dist/api/src/database/prisma-client')
const Redis = require('ioredis')

async function database() {
  const client = createPrismaClient(process.env.DATABASE_URL, 1)
  try {
    await client.$queryRaw`SELECT 1`
  } finally {
    await client.$disconnect()
  }

}

async function queue() {
  const client = new Redis(process.env.REDIS_URL, { lazyConnect: true, enableOfflineQueue: false,
    connectTimeout: 2000, commandTimeout: 2000, retryStrategy: () => null })
  client.on('error', () => undefined)
  try {
    await client.connect()
    if (await client.ping() !== 'PONG') throw Error('Redis unavailable')
  } finally {
    client.disconnect()
  }
}

Promise.all([
  database(), queue(), access(process.env.STORAGE_VAULT_DIR, constants.R_OK | constants.W_OK),
  fetch(new URL('/internal/v1/health/ready', process.env.DOCUMENT_PARSER_ORIGIN), {
    signal: AbortSignal.timeout(2000),
  }).then(response => { if (!response.ok) throw Error('AI unavailable') }),
]).catch(() => { process.exitCode = 1 })
