import assert from 'node:assert/strict'
import { test } from 'node:test'
import { OsEventTypeList as E } from '@evenrealities/even_hub_sdk'

test('the host exit dialog does not foreground the Personal signer until the app returns', async () => {
  const { personalHostStep } = await import('../src/lifecycle.ts')
  const opened = personalHostStep('asked', E.FOREGROUND_ENTER_EVENT)
  assert.deepEqual(opened, { next: 'open', foreground: false, quit: false })
  const cancelled = personalHostStep(opened.next, E.FOREGROUND_EXIT_EVENT)
  assert.deepEqual(cancelled, { next: 'none', foreground: true, quit: false })
  const closed = personalHostStep(opened.next, E.SYSTEM_EXIT_EVENT)
  assert.deepEqual(closed, { next: 'none', foreground: false, quit: true })
  assert.equal(personalHostStep('none', E.ABNORMAL_EXIT_EVENT).foreground, false)
})
