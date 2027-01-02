import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

const directory = 'gateway/native'
const sources = readdirSync(directory).filter(name => name.endsWith('.c')).map(name => join(directory, name))
execFileSync('gcc', [
  '-O2', '-Wall', '-Wextra', '-Werror', '-fstack-protector-strong', '-D_FORTIFY_SOURCE=2',
  '-Wl,-z,relro,-z,now', '-o', join(process.argv[2] ?? 'dist', 'protected'), ...sources, '-lssl', '-lcrypto',
], { stdio: 'inherit' })
