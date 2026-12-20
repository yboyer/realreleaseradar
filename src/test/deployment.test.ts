import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test as it } from 'node:test'

it('passes the exported Docker secrets by name only', () => {
  const guide = readFileSync(new URL('../../README.md', import.meta.url), 'utf8')
  for (const key of ['CLIENT_SECRET', 'TOKEN_ENCRYPTION_KEY']) {
    assert.ok(guide.includes(`-e ${key} \\\n`))
    assert.ok(!guide.includes(`-e ${key}=`))
  }
})
