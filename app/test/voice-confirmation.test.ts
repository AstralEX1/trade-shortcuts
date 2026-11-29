import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cancellationCleared, countdownDecision, parseVoiceReply } from '../src/voice-confirmation.ts'

test('Hybrid voice rejects malformed responses and never treats them as silence', () => {
  for (const value of [null, {}, { heard: '', answer: 'yes', close: null }, { heard: 1, answer: null, close: null }, { heard: 'no', answer: 'no' }]) {
    assert.throws(() => parseVoiceReply(value), /Invalid voice response/)
  }
  assert.equal(parseVoiceReply({ heard: 'Да', answer: 'yes', close: null }).answer, 'yes')
})

test('one yes is enough; cancellation silence passes while no or ambiguous speech stops', () => {
  assert.equal(cancellationCleared({ heard: '', answer: null, close: null }), true)
  assert.equal(cancellationCleared({ heard: 'yes', answer: 'yes', close: null }), true)
  for (const heard of ['no', 'wait no', 'unclear', 'close BTC']) {
    assert.equal(cancellationCleared({ heard, answer: heard === 'no' ? 'no' : null, close: null }), false)
  }
})

test('countdown cannot send on stale review, early timer, pending or failed cancellation check', () => {
  const ready = { valid: true, now: 5000, ends: 5000, microphoneIdle: true, cancelChecked: true }
  assert.equal(countdownDecision(ready), 'confirm')
  assert.equal(countdownDecision({ ...ready, valid: false }), 'stop')
  assert.equal(countdownDecision({ ...ready, now: 4999 }), 'wait')
  assert.equal(countdownDecision({ ...ready, microphoneIdle: false }), 'wait')
  assert.equal(countdownDecision({ ...ready, cancelChecked: false }), 'stop')
  assert.equal(countdownDecision({ ...ready, now: 25_001, microphoneIdle: false }), 'stop')
})
