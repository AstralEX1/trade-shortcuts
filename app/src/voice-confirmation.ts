export type VoiceReply = { heard: string; answer: 'yes' | 'no' | null; close: { all: boolean; coin?: string } | null }

export function parseVoiceReply(value: unknown): VoiceReply {
  if (!value || typeof value !== 'object') throw new Error('Invalid voice response')
  const { heard, answer, close } = value as Partial<VoiceReply>
  if (typeof heard !== 'string' || (answer !== 'yes' && answer !== 'no' && answer !== null) ||
    (answer !== null && !heard.trim()) ||
    (close !== null && (!close || typeof close.all !== 'boolean' || (close.coin !== undefined && typeof close.coin !== 'string')))) {
    throw new Error('Invalid voice response')
  }
  return { heard, answer, close }
}

export function cancellationCleared(reply: VoiceReply): boolean {
  return reply.answer === 'yes' || (reply.answer === null && !reply.heard.trim() && reply.close === null)
}

export function countdownDecision(o: { valid: boolean; now: number; ends: number; microphoneIdle: boolean; cancelChecked: boolean }): 'stop' | 'wait' | 'confirm' {
  if (!o.valid || o.now > o.ends + 20_000) return 'stop'
  if (o.now < o.ends || !o.microphoneIdle) return 'wait'
  return o.cancelChecked ? 'confirm' : 'stop'
}
