import { Prisma } from '../../database/generated/client'

export async function lockTenderItems(tx: Prisma.TransactionClient, organizationId: string, tenderId: string) {
  const schema = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL).searchParams.get('schema') : null
  const namespace = Prisma.raw(`"${(schema ?? 'public').replaceAll('"', '""')}"`)
  await tx.$queryRaw`SELECT id FROM ${namespace}.tenders WHERE id = ${tenderId}::uuid
    AND organization_id = ${organizationId}::uuid FOR UPDATE`
}
