import { createPrismaClient } from '../../api/src/database/prisma-client'

async function main() {
  const databaseUrl = process.env.DATABASE_MIGRATION_URL
  const url = databaseUrl ? new URL(databaseUrl) : null
  if (url?.hostname !== 'postgres' || url.pathname !== '/medtender' || url.searchParams.get('schema') !== 'medtender') {
    throw new Error('E2E fixtures require the isolated Compose database.')
  }
  const db = createPrismaClient(databaseUrl, 1)
  try {
    const manager = await db.user.findUniqueOrThrow({ where: { email: 'bid.manager@medtender.demo' } })
    const org = await db.organization.upsert({ where: { slug: 'pilot-isolation' }, update: {},
      create: { slug: 'pilot-isolation', name: 'Tổ chức cách ly tổng hợp' } })
    await db.organizationMembership.upsert({
      where: { organizationId_userId: { organizationId: org.id, userId: manager.id } },
      update: {}, create: { organizationId: org.id, userId: manager.id, role: 'BID_MANAGER' },
    })
  } finally {
    await db.$disconnect()
  }
}

void main().catch(() => { process.exitCode = 1 })
