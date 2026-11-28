import { TenderDetailView } from '../../../../../features/tenders/components/tender-detail'

export default async function TenderDetailPage({ params, searchParams }: {
  params: Promise<{ orgSlug: string; tenderId: string }>
  searchParams: Promise<{ run?: string | string[] }>
}) {
  const [{ orgSlug, tenderId }, query] = await Promise.all([params, searchParams])
  const runId = typeof query.run === 'string' && /^[a-f0-9-]{36}$/i.test(query.run) ? query.run : undefined
  return <TenderDetailView slug={orgSlug} id={tenderId} initialRunId={runId} />
}
