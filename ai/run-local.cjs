const { spawn } = require('node:child_process')

const keys = ['PATH', 'DOCUMENT_PARSER_TOKEN', 'OCR_LANGS', 'TESSDATA_PREFIX']
const env = Object.fromEntries(keys.filter(key => process.env[key]).map(key => [key, process.env[key]]))
const child = spawn('.venv/bin/python', [
  '-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '8000', '--reload',
], { stdio: 'inherit', env })

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => child.kill(signal))
}
child.once('error', error => {
  console.error(error.message)
  process.exitCode = 1
})
child.once('exit', code => {
  process.exitCode = code ?? 1
})
