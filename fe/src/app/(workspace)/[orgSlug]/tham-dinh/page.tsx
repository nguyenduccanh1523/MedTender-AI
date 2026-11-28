import { ReviewQueue } from '../../../../features/reviews/review-queue'

export default async function ReviewQueuePage({ params }: { params: Promise<{ orgSlug: string }> }) {
  const { orgSlug } = await params
  return <ReviewQueue slug={orgSlug} />
}
