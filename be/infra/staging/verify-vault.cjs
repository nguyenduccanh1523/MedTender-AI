const { createHash } = require('node:crypto')
const { createReadStream } = require('node:fs')
const { resolve, sep } = require('node:path')
const { createInterface } = require('node:readline')

async function main() {
  const vault = resolve('/vault')
  const manifest = createInterface({ input: process.stdin })
  let count = 0
  for await (const row of manifest) {
    const [key, expectedHash, expectedBytes] = row.split('\t')
    const path = resolve(vault, key)
    if (!path.startsWith(vault + sep)) throw new Error('Invalid object path in backup manifest')
    const hash = createHash('sha256')
    let bytes = 0
    for await (const chunk of createReadStream(path)) {
      hash.update(chunk)
      bytes += chunk.length
    }
    if (hash.digest('hex') !== expectedHash || String(bytes) !== expectedBytes) {
      throw new Error('Restored object checksum or size differs from its database record')
    }
    count++
  }
  if (!count) throw new Error('Run the browser workflow before testing restore')
  console.log(`Verified ${count} objects against SHA-256 and size in PostgreSQL.`)
}
main().catch(error => {
  console.error(error.code || error.message)
  process.exitCode = 1
})
