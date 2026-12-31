// DerBruden.com 2026 Season Wrapped — stories navigation & interactive bump chart.
;(function () {
  const stage = document.querySelector('.story-stage')
  const viewport = document.getElementById('slides-viewport')
  if (!stage || !viewport) return

  document.documentElement.classList.add('js-enabled')

  const slides = Array.from(viewport.querySelectorAll('.story-slide'))
  const total = slides.length
  if (!total) return

  const progressBar = document.getElementById('progress-bar')
  const counterEl = document.getElementById('slide-counter')
  const hintEl = document.getElementById('dock-hint')
  const btnPrev = document.getElementById('btn-prev')
  const btnNext = document.getElementById('btn-next')
  const desktopPrev = document.getElementById('desktop-prev')
  const desktopNext = document.getElementById('desktop-next')
  const startBtn = document.getElementById('start-wrapped')
  const replayBtn = document.getElementById('replay-wrapped')
  const shareBtn = document.getElementById('share-slide')
  const shareToast = document.getElementById('share-toast')
  const openIndexBtn = document.getElementById('open-index')
  const closeIndexBtn = document.getElementById('close-index')
  const indexSheet = document.getElementById('index-sheet')
  const indexList = document.getElementById('index-list')

  // Build segmented progress bar + All Cards index list
  const segButtons = []
  const indexButtons = []

  slides.forEach((slide, i) => {
    const title = slide.dataset.title || `Card ${i + 1}`
    const sub = slide.dataset.sub || ''

    if (progressBar) {
      const seg = document.createElement('button')
      seg.type = 'button'
      seg.className = 'progress-seg'
      seg.setAttribute('role', 'tab')
      seg.setAttribute('aria-label', `Card ${i + 1}: ${title}`)
      seg.addEventListener('click', () => goTo(i))
      progressBar.appendChild(seg)
      segButtons.push(seg)
    }

    if (indexList) {
      const li = document.createElement('li')
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'index-item-btn'
      const num = document.createElement('span')
      num.className = 'index-item-num'
      num.textContent = String(i + 1).padStart(2, '0')
      const wrap = document.createElement('span')
      const t = document.createElement('span')
      t.className = 'index-item-title'
      t.textContent = title
      wrap.appendChild(t)
      if (sub) {
        const s = document.createElement('span')
        s.className = 'index-item-sub'
        s.textContent = sub
        wrap.appendChild(s)
      }
      btn.appendChild(num)
      btn.appendChild(wrap)
      btn.addEventListener('click', () => {
        goTo(i)
        closeIndex()
      })
      li.appendChild(btn)
      indexList.appendChild(li)
      indexButtons.push(btn)
    }
  })

  function parseInitialSlide() {
    const m = String(window.location.hash || '').match(/slide=(\d+)/i)
    if (!m) return 0
    const idx = Number(m[1]) - 1
    return idx >= 0 && idx < total ? idx : 0
  }

  let current = parseInitialSlide()
  let toastTimer = null

  function goTo(index, { updateHash = true } = {}) {
    const next = Math.max(0, Math.min(total - 1, index))
    current = next

    slides.forEach((slide, i) => {
      const active = i === current
      slide.classList.toggle('is-active', active)
      slide.setAttribute('aria-hidden', active ? 'false' : 'true')
      if (active) slide.scrollTop = 0
    })

    const activeSlide = slides[current]
    stage.dataset.theme = activeSlide.dataset.theme || 'cover'

    segButtons.forEach((seg, i) => {
      seg.classList.toggle('is-active', i === current)
      seg.classList.toggle('is-done', i < current)
      seg.setAttribute('aria-selected', i === current ? 'true' : 'false')
    })

    indexButtons.forEach((btn, i) => {
      btn.classList.toggle('is-current', i === current)
    })

    if (counterEl) counterEl.textContent = `${current + 1} / ${total}`

    const atStart = current === 0
    const atEnd = current === total - 1
    if (btnPrev) btnPrev.disabled = atStart
    if (desktopPrev) desktopPrev.disabled = atStart
    if (btnNext) {
      btnNext.disabled = false
      btnNext.innerHTML = atEnd ? 'Replay &circlearrowleft;' : 'Next &rarr;'
    }
    if (desktopNext) desktopNext.disabled = atEnd

    if (hintEl) {
      hintEl.textContent = atEnd ? 'End of recap' : atStart ? 'Tap or swipe' : activeSlide.dataset.title || ''
    }

    if (updateHash && window.history && typeof window.history.replaceState === 'function') {
      const hash = `#slide=${current + 1}`
      if (window.location.hash !== hash) {
        try {
          window.history.replaceState(null, '', hash)
        } catch {
          // Ignore security restrictions in non-standard environments
        }
      }
    }
  }

  function nextSlide() {
    if (current < total - 1) goTo(current + 1)
    else goTo(0)
  }

  function prevSlide() {
    if (current > 0) goTo(current - 1)
  }

  function openIndex() {
    if (!indexSheet) return
    indexSheet.hidden = false
    if (closeIndexBtn) closeIndexBtn.focus()
  }

  function closeIndex() {
    if (!indexSheet) return
    indexSheet.hidden = true
    if (openIndexBtn) openIndexBtn.focus()
  }

  function showToast(msg) {
    if (!shareToast) return
    shareToast.textContent = msg
    shareToast.classList.add('is-visible')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => shareToast.classList.remove('is-visible'), 1800)
  }

  if (btnPrev) btnPrev.addEventListener('click', prevSlide)
  if (btnNext) btnNext.addEventListener('click', nextSlide)
  if (desktopPrev) desktopPrev.addEventListener('click', prevSlide)
  if (desktopNext) desktopNext.addEventListener('click', () => current < total - 1 && goTo(current + 1))
  if (startBtn) startBtn.addEventListener('click', () => goTo(1))
  if (replayBtn) replayBtn.addEventListener('click', () => goTo(0))
  if (openIndexBtn) openIndexBtn.addEventListener('click', openIndex)
  if (closeIndexBtn) closeIndexBtn.addEventListener('click', closeIndex)

  if (shareBtn) {
    shareBtn.addEventListener('click', async () => {
      const url = `${window.location.origin}${window.location.pathname}#slide=${current + 1}`
      const title = slides[current]?.dataset.title || '2026 Season Wrapped'
      if (navigator.share) {
        try {
          await navigator.share({ title: `Der Bruden 2026 Wrapped: ${title}`, url })
          return
        } catch {
          // Fall through to clipboard copy if cancelled or unsupported
        }
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        try {
          await navigator.clipboard.writeText(url)
          showToast('Card link copied!')
          return
        } catch {
          // Fall through
        }
      }
      showToast(`Share #slide=${current + 1}`)
    })
  }

  // Tap left 30% / right 70% on slide body (ignoring interactive elements)
  viewport.addEventListener('click', e => {
    if (indexSheet && !indexSheet.hidden) return
    if (e.target.closest('a, button, input, select, summary, [data-no-tap]')) return
    const rect = viewport.getBoundingClientRect()
    if (!rect.width) return
    const ratio = (e.clientX - rect.left) / rect.width
    if (ratio < 0.3) prevSlide()
    else if (current < total - 1) goTo(current + 1)
  })

  // Touch swipe navigation
  let touchStartX = 0
  let touchStartY = 0
  let touchTracking = false

  viewport.addEventListener(
    'touchstart',
    e => {
      if (e.touches.length !== 1) return
      if (e.target.closest('[data-no-tap]')) return
      touchStartX = e.touches[0].clientX
      touchStartY = e.touches[0].clientY
      touchTracking = true
    },
    { passive: true }
  )

  viewport.addEventListener(
    'touchend',
    e => {
      if (!touchTracking || !e.changedTouches.length) return
      touchTracking = false
      const dx = e.changedTouches[0].clientX - touchStartX
      const dy = e.changedTouches[0].clientY - touchStartY
      if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        if (dx < 0 && current < total - 1) goTo(current + 1)
        else if (dx > 0 && current > 0) goTo(current - 1)
      }
    },
    { passive: true }
  )

  // Keyboard navigation
  document.addEventListener('keydown', e => {
    if (indexSheet && !indexSheet.hidden) {
      if (e.key === 'Escape') closeIndex()
      return
    }
    if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return
    if (e.key === 'ArrowRight' || e.key === ' ') {
      if (e.key === ' ') e.preventDefault()
      if (current < total - 1) goTo(current + 1)
    } else if (e.key === 'ArrowLeft') {
      prevSlide()
    } else if (e.key === 'Home') {
      goTo(0)
    } else if (e.key === 'End') {
      goTo(total - 1)
    }
  })

  window.addEventListener('hashchange', () => {
    goTo(parseInitialSlide(), { updateHash: false })
  })

  // --- Slide 6: 2026 Weekly Power Rankings Bump Chart (W0 -> W13) ---
  const BUMP_DATA = {
    weeks: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
    featured: ['CR', 'DM', 'GM', 'JH'],
    owners: {
      CR: {
        color: '#5ee39a',
        ranks: [3, 10, 5, 5, 7, 5, 5, 4, 4, 1, 1, 1, 1, 1],
        blurb: 'CR: #10 after W1 & #7 after W4, then #1 for the final 5 weeks straight (10-3, Champ).',
      },
      DM: {
        color: '#60a5fa',
        ranks: [10, 6, 8, 7, 4, 3, 2, 3, 1, 3, 2, 2, 2, 2],
        blurb: 'DM: Preseason #10 to #1 in W8 and #2 final Elo (10-3, #1 seed, Runner-up).',
      },
      JO: {
        color: '#f5c542',
        ranks: [1, 2, 1, 1, 1, 4, 1, 1, 3, 4, 3, 3, 3, 3],
        blurb: 'JO: Held #1 Power Ranking 6 of the first 8 weeks (started 4-0, 6-1; finished 9-4).',
      },
      AR: {
        color: '#c084fc',
        ranks: [7, 9, 6, 6, 3, 2, 4, 2, 2, 2, 4, 5, 4, 4],
        blurb: 'AR: Peaked at #2 four times before a late 1-5 skid to 6-7 — then dropped 200.38 in the QF.',
      },
      IK: {
        color: '#34d399',
        ranks: [4, 1, 3, 3, 6, 8, 7, 7, 8, 6, 7, 6, 5, 5],
        blurb: 'IK: #1 after W1, sank to #8 at 1-4, then climbed back to #5 (7-6, #3 PF).',
      },
      DN: {
        color: '#38bdf8',
        ranks: [8, 4, 7, 8, 5, 6, 6, 6, 7, 8, 6, 4, 6, 6],
        blurb: 'DN: Steady mid-pack grind (#4–#8 all season) to 7-6 and a Semifinal berth.',
      },
      JH: {
        color: '#fb923c',
        ranks: [2, 3, 2, 2, 2, 1, 3, 5, 5, 5, 5, 7, 7, 7],
        blurb: 'JH: Peaked at #1 in Week 5 (3-2), then slid 2-6 to #7 and missed the playoffs.',
      },
      AN: {
        color: '#f472b6',
        ranks: [6, 7, 10, 10, 9, 9, 8, 8, 6, 7, 8, 8, 8, 8],
        blurb: 'AN: Started 0-3 (#10), rallied to #6 in W8, then dropped the last 4 to finish 4-9.',
      },
      ZS: {
        color: '#a3e635',
        ranks: [9, 8, 9, 9, 10, 10, 10, 10, 9, 10, 9, 9, 9, 9],
        blurb: 'ZS: Spent the whole year #8–#10 and never won two games in a row (4-9).',
      },
      GM: {
        color: '#ff6b6b',
        ranks: [5, 5, 4, 4, 8, 7, 9, 9, 10, 9, 10, 10, 10, 10],
        blurb: 'GM: #4 after W2 & W3 (2-0 start), then crashed to #10 for his first-ever Diaper (3-10).',
      },
    },
  }

  function initBumpChart() {
    const svg = document.getElementById('bump-chart')
    const pillsWrap = document.getElementById('bump-pills')
    const caption = document.getElementById('bump-caption')
    if (!svg || !pillsWrap) return

    const NS = 'http://www.w3.org/2000/svg'
    const el = (tag, attrs = {}, text = null) => {
      const node = document.createElementNS(NS, tag)
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v))
      if (text !== null) node.textContent = text
      return node
    }

    const W = 360
    const H = 220
    const padL = 24
    const padR = 30
    const padT = 16
    const padB = 24
    const plotW = W - padL - padR
    const plotH = H - padT - padB
    const xFor = i => padL + (i / (BUMP_DATA.weeks.length - 1)) * plotW
    const yFor = rank => padT + ((rank - 1) / 9) * plotH

    let selected = 'FEATURED'

    function renderBump() {
      svg.innerHTML = ''

      // Horizontal rank guides (#1, #4, #7, #10)
      for (const r of [1, 4, 7, 10]) {
        const y = yFor(r)
        svg.appendChild(
          el('line', {
            x1: padL,
            y1: y,
            x2: W - padR,
            y2: y,
            stroke: 'rgba(255,255,255,0.1)',
            'stroke-width': 1,
          })
        )
        svg.appendChild(
          el(
            'text',
            {
              x: padL - 6,
              y: y + 3,
              'text-anchor': 'end',
              fill: 'rgba(255,255,255,0.52)',
              'font-size': 8.5,
              'font-weight': 700,
            },
            `#${r}`
          )
        )
      }

      // Week labels
      for (const w of [0, 3, 6, 9, 13]) {
        svg.appendChild(
          el(
            'text',
            {
              x: xFor(w),
              y: H - 6,
              'text-anchor': 'middle',
              fill: 'rgba(255,255,255,0.52)',
              'font-size': 8.5,
              'font-weight': 700,
            },
            `W${w}`
          )
        )
      }

      const keys = Object.keys(BUMP_DATA.owners)
      const isHighlighted = owner => (selected === 'FEATURED' ? BUMP_DATA.featured.includes(owner) : selected === owner)

      // Draw dimmed lines first, highlighted lines on top
      const ordered = keys.slice().sort((a, b) => Number(isHighlighted(a)) - Number(isHighlighted(b)))

      for (const owner of ordered) {
        const info = BUMP_DATA.owners[owner]
        const hi = isHighlighted(owner)
        const d = info.ranks
          .map((r, i) => `${i === 0 ? 'M' : 'L'}${xFor(i).toFixed(1)},${yFor(r).toFixed(1)}`)
          .join(' ')

        svg.appendChild(
          el('path', {
            d,
            fill: 'none',
            stroke: hi ? info.color : 'rgba(255,255,255,0.2)',
            'stroke-width': hi ? (selected === owner ? 3.2 : 2.3) : 1.1,
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
            opacity: hi ? 1 : 0.45,
          })
        )

        const lastRank = info.ranks[info.ranks.length - 1]
        const endX = xFor(info.ranks.length - 1)
        const endY = yFor(lastRank)

        if (hi) {
          svg.appendChild(
            el('circle', {
              cx: endX.toFixed(1),
              cy: endY.toFixed(1),
              r: selected === owner ? 4 : 3,
              fill: info.color,
            })
          )
          svg.appendChild(
            el(
              'text',
              {
                x: endX + 6,
                y: endY + 3,
                fill: info.color,
                'font-size': 9,
                'font-weight': 900,
              },
              owner
            )
          )
        }
      }

      if (caption) {
        caption.textContent =
          selected === 'FEATURED'
            ? 'Spotlight: CR (#10→#1), DM (#10→#2), GM (#4→#10), JH (W5 #1). Tap any owner to isolate.'
            : BUMP_DATA.owners[selected].blurb
      }
    }

    const pillDefs = [
      { id: 'FEATURED', label: 'Top 4' },
      ...Object.keys(BUMP_DATA.owners).map(o => ({ id: o, label: o })),
    ]
    const pillButtons = []

    for (const def of pillDefs) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'bump-pill' + (def.id === selected ? ' is-selected' : '')
      btn.textContent = def.label
      btn.dataset.owner = def.id
      btn.addEventListener('click', () => {
        selected = def.id
        pillButtons.forEach(b => b.classList.toggle('is-selected', b.dataset.owner === selected))
        renderBump()
      })
      pillsWrap.appendChild(btn)
      pillButtons.push(btn)
    }

    renderBump()
  }

  initBumpChart()
  goTo(current, { updateHash: false })
})()
