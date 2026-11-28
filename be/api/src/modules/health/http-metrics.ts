import type { IncomingMessage, ServerResponse } from 'node:http'

const limits = [0.05, 0.1, 0.25, 0.5, 1, 2, 5]
const durations = Array<number>(limits.length).fill(0)
const counters = new Map<string, number>()
let sum = 0
let count = 0

export function countHttpRequest(req: IncomingMessage, res: ServerResponse, next: () => void) {
  if (req.url?.startsWith('/api/v1/')) {
    const start = performance.now()
    res.once('finish', () => {
      const status = `${Math.floor(res.statusCode / 100)}xx`
      counters.set(status, (counters.get(status) ?? 0) + 1)
      const seconds = (performance.now() - start) / 1_000
      sum += seconds
      count++
      limits.forEach((limit, index) => { if (seconds <= limit) durations[index]++ })
    })
  }
  next()
}

export function httpMetrics() {
  return [
    '# TYPE medtender_http_requests_total counter',
    ...[...counters].map(([status, value]) => `medtender_http_requests_total{status="${status}"} ${value}`),
    '# TYPE medtender_http_request_duration_seconds histogram',
    ...limits.map((limit, index) => `medtender_http_request_duration_seconds_bucket{le="${limit}"} ${durations[index]}`),
    `medtender_http_request_duration_seconds_bucket{le="+Inf"} ${count}`,
    `medtender_http_request_duration_seconds_count ${count}`,
    `medtender_http_request_duration_seconds_sum ${sum}`,
  ]
}
