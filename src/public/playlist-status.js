const form = document.querySelector('.create-now')
const button = form.querySelector('button')
const label = button.querySelector('span')
const result = form.querySelector('[role="status"]')
const labels = JSON.parse(form.dataset.labels)

async function refreshStatus() {
  try {
    const response = await fetch('/playlist-status')
    if (!response.ok) return
    const { phase } = await response.json()
    if (!Object.hasOwn(labels, phase)) return
    form.action = phase === 'searching' ? '/cancel' : '/createNow'
    button.disabled = phase === 'updating' || phase === 'cancelling'
    result.hidden = phase !== 'noNewTracks'
    if (label.textContent !== labels[phase]) label.textContent = labels[phase]
  } catch {
    // Retry temporary network failures on the next poll.
  } finally {
    setTimeout(refreshStatus, 2000)
  }
}

void refreshStatus()
