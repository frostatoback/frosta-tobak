/**
 * Only one window may work with the inventory at a time. Two windows would each keep their own copy in memory and
 * write over each other, so the second one has to take over, and the first one stops.
 */
const NAME = 'xv-inventering'

export function claim(steal: boolean, onLost: () => void): Promise<boolean> {
  if (!navigator.locks) return Promise.resolve(true)
  return new Promise((done) => {
    const ctl = new AbortController()
    // A page that is being reloaded holds its claim for a moment, so wait a little before giving up.
    const timer = setTimeout(() => ctl.abort(), 900)
    let mine = false
    navigator.locks.request(NAME, steal ? { steal: true } : { signal: ctl.signal }, () => {
      clearTimeout(timer)
      mine = true
      done(true)
      return new Promise<void>(() => {})
    }).catch(() => (mine ? onLost() : done(false)))
  })
}
