import { useEffect, useRef, useState } from 'react'
import mark from '../../../build/icon.svg'
import wordmark from './assets/hrishikesh-wordmark.png'
import { supabase, supabaseAuthConfigured } from './auth/supabase'
import './assets/standalone.css'

const defaultShortcuts = [
  { name: 'Google', url: 'https://www.google.com/', tone: 'google' },
  { name: 'YouTube', url: 'https://www.youtube.com/', tone: 'youtube' },
  { name: 'Gmail', url: 'https://mail.google.com/', tone: 'gmail' },
  { name: 'Twitch', url: 'https://www.twitch.tv/', tone: 'twitch' }
]
const HISTORY_KEY = 'hrx-home-history'
const SHORTCUTS_KEY = 'hrx-standalone-shortcuts'

function readStored(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null')
    return value ?? fallback
  } catch {
    return fallback
  }
}

function normalizeAddress(value) {
  const input = value.trim()
  if (!input) return ''
  if (/^https?:\/\//i.test(input)) return input
  if (/^[\w-]+\.[a-z]{2,}(?:[/:?#].*)?$/i.test(input)) return `https://${input}`
  return `https://www.google.com/search?q=${encodeURIComponent(input)}`
}

function faviconFor(url) {
  try {
    return `https://www.google.com/s2/favicons?domain=${new URL(url).hostname}&sz=128`
  } catch {
    return ''
  }
}

function StandaloneHome() {
  const [query, setQuery] = useState('')
  const [user, setUser] = useState(null)
  const [accountOpen, setAccountOpen] = useState(false)
  const [authMessage, setAuthMessage] = useState('')
  const [history, setHistory] = useState(() => readStored(HISTORY_KEY, []))
  const [shortcuts, setShortcuts] = useState(() => {
    const saved = readStored(SHORTCUTS_KEY, null)
    return Array.isArray(saved) ? saved : defaultShortcuts
  })
  const [suggestionsOpen, setSuggestionsOpen] = useState(false)
  const [activeSuggestion, setActiveSuggestion] = useState(-1)
  const [shortcutMenu, setShortcutMenu] = useState('')
  const [modal, setModal] = useState(null)
  const [shortcutName, setShortcutName] = useState('')
  const [shortcutUrl, setShortcutUrl] = useState('')
  const [shortcutError, setShortcutError] = useState('')
  const [now, setNow] = useState(new Date())
  const [updateReady, setUpdateReady] = useState(false)
  const inputRef = useRef(null)

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    const showUpdate = () => setUpdateReady(true)
    window.addEventListener('hrx-update-ready', showUpdate)
    return () => window.removeEventListener('hrx-update-ready', showUpdate)
  }, [])

  const applyAvailableUpdate = async () => {
    window.hrxApplyAvailableUpdate = true
    const registration = await navigator.serviceWorker?.getRegistration()
    if (registration?.waiting) {
      registration.waiting.postMessage({ type: 'HRX_APPLY_UPDATE' })
    } else {
      window.location.reload()
    }
  }

  useEffect(() => {
    if (!supabase) return undefined
    let active = true
    const finishSignIn = async () => {
      const url = new URL(window.location.href)
      const errorDescription = url.searchParams.get('error_description')
      if (errorDescription) {
        if (active) setAuthMessage(errorDescription)
        url.searchParams.delete('error')
        url.searchParams.delete('error_description')
        window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`)
        return
      }
      const code = url.searchParams.get('code')
      if (code) {
        const { error } = await supabase.auth.exchangeCodeForSession(code)
        if (active && error) setAuthMessage(error.message)
        url.searchParams.delete('code')
        window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`)
      }
    }
    void finishSignIn()
    void supabase.auth.getSession().then(({ data }) => {
      if (active) setUser(data.session?.user || null)
    })
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      if (active) setUser(session?.user || null)
    })
    return () => {
      active = false
      data.subscription.unsubscribe()
    }
  }, [])

  useEffect(() => {
    const closeMenus = (event) => {
      if (event.key === 'Escape') {
        setAccountOpen(false)
        setShortcutMenu('')
        setModal(null)
        setSuggestionsOpen(false)
      }
    }
    window.addEventListener('keydown', closeMenus)
    return () => window.removeEventListener('keydown', closeMenus)
  }, [])

  const saveShortcuts = (next) => {
    setShortcuts(next)
    localStorage.setItem(SHORTCUTS_KEY, JSON.stringify(next))
  }

  const recordVisit = (name, url) => {
    const next = [
      { name, url, visitedAt: Date.now() },
      ...history.filter((entry) => entry.url !== url)
    ].slice(0, 8)
    setHistory(next)
    localStorage.setItem(HISTORY_KEY, JSON.stringify(next))
  }

  const openUrl = (url, name = '') => {
    const target = normalizeAddress(url)
    if (!target) return
    recordVisit(
      name || (target.includes('/search?') ? query.trim() : new URL(target).hostname),
      target
    )
    window.open(target, '_blank', 'noopener,noreferrer')
    setSuggestionsOpen(false)
  }

  const signIn = async () => {
    if (!supabaseAuthConfigured || !supabase) {
      setAuthMessage('Google sign-in is not configured for this website yet.')
      return
    }
    setAuthMessage('')
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.origin }
    })
    if (error) setAuthMessage(error.message)
  }

  const signOut = async () => {
    const { error } = (await supabase?.auth.signOut()) || {}
    setAccountOpen(false)
    setAuthMessage(error?.message || '')
  }

  const displayName = user?.user_metadata?.full_name || user?.user_metadata?.name || user?.email
  const avatarUrl = [user?.user_metadata?.avatar_url, user?.user_metadata?.picture].find(
    (value) => typeof value === 'string' && value.startsWith('https://')
  )
  const greeting =
    now.getHours() < 12 ? 'Good morning' : now.getHours() < 17 ? 'Good afternoon' : 'Good evening'
  const matchingHistory = history
    .filter((entry) =>
      `${entry.name} ${entry.url}`.toLowerCase().includes(query.trim().toLowerCase())
    )
    .slice(0, 4)
  const suggestions = query.trim()
    ? [
        ...matchingHistory.map((entry) => ({ ...entry, kind: 'history' })),
        {
          name: `Search Google for “${query.trim()}”`,
          url: normalizeAddress(query),
          kind: 'search'
        }
      ]
    : history.slice(0, 5).map((entry) => ({ ...entry, kind: 'history' }))

  const submitSearch = (event) => {
    event.preventDefault()
    openUrl(query)
  }

  const saveShortcut = (event) => {
    event.preventDefault()
    const name = shortcutName.trim().slice(0, 24)
    const target = normalizeAddress(shortcutUrl)
    try {
      const parsed = new URL(target)
      if (!name || !shortcutUrl.trim()) return
      if (!['https:', 'http:'].includes(parsed.protocol))
        throw new Error('Use a valid website address.')
      if (shortcuts.some((item) => item.url === parsed.href && item.url !== modal?.url)) {
        setShortcutError('That website is already on your home page.')
        return
      }
      const item = { name, url: parsed.href, tone: 'custom' }
      saveShortcuts(
        modal?.url
          ? shortcuts.map((shortcut) => (shortcut.url === modal.url ? item : shortcut))
          : [...shortcuts, item]
      )
      setModal(null)
      setShortcutError('')
    } catch (error) {
      setShortcutError(error.message || 'Enter a valid website address.')
    }
  }

  return (
    <main className="standalone-home">
      {updateReady && (
        <div className="standalone-update-backdrop" role="presentation">
          <section
            className="standalone-update-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="standalone-update-title"
          >
            <span className="standalone-update-kicker">HRX SYSTEM UPDATE</span>
            <h2 id="standalone-update-title">Your new update is ready</h2>
            <p>Refresh Hrishikesh now to use the latest version.</p>
            <div className="standalone-update-actions">
              <button type="button" onClick={() => setUpdateReady(false)}>
                Later
              </button>
              <button type="button" onClick={() => void applyAvailableUpdate()}>
                Update now <span aria-hidden="true">↗</span>
              </button>
            </div>
          </section>
        </div>
      )}
      <header className="standalone-bar">
        <div className="standalone-brand">
          <img src={mark} alt="" />
          <span>HRISHIKESH</span>
          <i>GAMING BROWSER</i>
        </div>
        <div className="standalone-actions">
          <button
            className="standalone-top-link"
            type="button"
            onClick={() => openUrl('https://mail.google.com/', 'Gmail')}
          >
            Gmail
          </button>
          <button
            className="standalone-top-link"
            type="button"
            onClick={() => openUrl('https://images.google.com/', 'Images')}
          >
            Images
          </button>
          {user ? (
            <button
              className="standalone-account-trigger"
              type="button"
              aria-label="Open account menu"
              aria-expanded={accountOpen}
              onClick={() => setAccountOpen((open) => !open)}
            >
              {avatarUrl ? (
                <img src={avatarUrl} alt="" />
              ) : (
                <span>{displayName?.slice(0, 1) || 'H'}</span>
              )}
            </button>
          ) : (
            <button className="standalone-sign-in" type="button" onClick={signIn}>
              Sign in
            </button>
          )}
          {accountOpen && user && (
            <div className="standalone-account-menu" role="menu">
              <strong>{displayName}</strong>
              <span>{user.email}</span>
              <button type="button" role="menuitem" onClick={signOut}>
                Sign out
              </button>
            </div>
          )}
        </div>
      </header>
      <section className="standalone-content">
        <p className="standalone-greeting">
          {greeting}, <strong>{displayName?.split(' ')[0] || 'Player'}</strong>
        </p>
        <img className="standalone-wordmark" src={wordmark} alt="Hrishikesh" />
        {authMessage && (
          <p className="standalone-auth-message" role="status">
            {authMessage}
          </p>
        )}
        <form className="standalone-search" onSubmit={submitSearch}>
          <span aria-hidden="true">⌕</span>
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setActiveSuggestion(-1)
            }}
            onFocus={() => setSuggestionsOpen(true)}
            onBlur={() => window.setTimeout(() => setSuggestionsOpen(false), 140)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown' && suggestionsOpen && suggestions.length) {
                event.preventDefault()
                setActiveSuggestion((index) => (index + 1) % suggestions.length)
              } else if (event.key === 'ArrowUp' && suggestionsOpen && suggestions.length) {
                event.preventDefault()
                setActiveSuggestion((index) => (index <= 0 ? suggestions.length - 1 : index - 1))
              } else if (
                event.key === 'Enter' &&
                activeSuggestion >= 0 &&
                suggestions[activeSuggestion]
              ) {
                event.preventDefault()
                openUrl(suggestions[activeSuggestion].url, suggestions[activeSuggestion].name)
              } else if (event.key === 'Escape') setSuggestionsOpen(false)
            }}
            placeholder="Dil ka khoya hua bhi mil jayega (shayad)... pehle type toh kar 💔"
            aria-label="Search or enter a web address"
            autoComplete="off"
          />
          <button
            className="standalone-lens"
            type="button"
            aria-label="Search by image"
            title="Search by image"
            onClick={() => openUrl('https://lens.google.com/', 'Google Lens')}
          >
            ◉
          </button>
          <button className="standalone-submit" type="submit" aria-label="Search">
            ⌕
          </button>
          {suggestionsOpen && suggestions.length > 0 && (
            <div className="standalone-suggestions" role="listbox" aria-label="Search suggestions">
              {suggestions.map((item, index) => (
                <button
                  key={`${item.kind}-${item.url}`}
                  type="button"
                  role="option"
                  aria-selected={activeSuggestion === index}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setActiveSuggestion(index)}
                  onClick={() => openUrl(item.url, item.name)}
                >
                  <span aria-hidden="true">{item.kind === 'history' ? '◷' : '⌕'}</span>
                  <strong>{item.name}</strong>
                  <small>{item.kind === 'history' ? item.url : 'Search the web'}</small>
                  <i>›</i>
                </button>
              ))}
            </div>
          )}
        </form>
        <div className="standalone-action-cards">
          <button
            type="button"
            className="standalone-action-card"
            onClick={() => openUrl('https://mail.google.com/', 'Gmail')}
          >
            <span className="standalone-action-icon gmail-mark">M</span>
            <span>
              <strong>Gmail</strong>
              <small>Open your inbox</small>
            </span>
          </button>
          <button
            type="button"
            className="standalone-action-card"
            onClick={() => openUrl('https://lens.google.com/', 'Google Lens')}
          >
            <span className="standalone-action-icon lens-mark">◉</span>
            <span>
              <strong>Search by image</strong>
              <small>Find things from a photo</small>
            </span>
          </button>
        </div>
        <section className="standalone-shortcuts-area" aria-label="Your shortcuts">
          <div className="standalone-shortcuts-heading">
            <h2>Quick access</h2>
            <span>Your sites, one click away</span>
          </div>
          <nav className="standalone-shortcuts" aria-label="Shortcuts">
            {shortcuts.map((item) => (
              <div className="standalone-shortcut" key={item.url}>
                <div className="standalone-shortcut-frame">
                  <button
                    className="standalone-shortcut-open"
                    type="button"
                    aria-label={`Open ${item.name}`}
                    onClick={() => openUrl(item.url, item.name)}
                  >
                    <span className={`standalone-shortcut-icon ${item.tone || 'custom'}`}>
                      <img
                        src={faviconFor(item.url)}
                        alt=""
                        onError={(event) => {
                          event.currentTarget.style.display = 'none'
                        }}
                      />
                      <i>{item.name.slice(0, 1).toUpperCase()}</i>
                    </span>
                    <strong>{item.name}</strong>
                  </button>
                  <button
                    className="standalone-shortcut-menu-button"
                    type="button"
                    title="Shortcut options"
                    aria-label={`Shortcut options for ${item.name}`}
                    aria-expanded={shortcutMenu === item.url}
                    onClick={() =>
                      setShortcutMenu((current) => (current === item.url ? '' : item.url))
                    }
                  >
                    ⋯
                  </button>
                  {shortcutMenu === item.url && (
                    <div className="standalone-shortcut-menu" role="menu">
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setModal(item)
                          setShortcutName(item.name)
                          setShortcutUrl(item.url)
                          setShortcutMenu('')
                        }}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          saveShortcuts(shortcuts.filter((shortcut) => shortcut.url !== item.url))
                          setShortcutMenu('')
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))}
            {shortcuts.length < 20 && (
              <button
                className="standalone-add-shortcut"
                type="button"
                onClick={() => {
                  setModal({})
                  setShortcutName('')
                  setShortcutUrl('')
                  setShortcutError('')
                }}
              >
                <span>＋</span>
                <strong>Add shortcut</strong>
              </button>
            )}
          </nav>
        </section>
        <footer className="standalone-footer">
          MADE BY HRISHIKESH <span>•</span> New tab, new world.
        </footer>
      </section>
      {modal && (
        <div
          className="standalone-modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setModal(null)
          }}
        >
          <form
            className="standalone-shortcut-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="shortcut-dialog-title"
            onSubmit={saveShortcut}
          >
            <div className="standalone-modal-top">
              <span>HRX HOME</span>
              <button type="button" aria-label="Close" onClick={() => setModal(null)}>
                ×
              </button>
            </div>
            <h2 id="shortcut-dialog-title">{modal.url ? 'Edit shortcut' : 'Add shortcut'}</h2>
            <label>
              NAME
              <input
                autoFocus
                maxLength="24"
                value={shortcutName}
                onChange={(event) => setShortcutName(event.target.value)}
                placeholder="Example: My site"
                required
              />
            </label>
            <label>
              WEBSITE ADDRESS
              <input
                value={shortcutUrl}
                onChange={(event) => setShortcutUrl(event.target.value)}
                placeholder="https://example.com"
                required
              />
            </label>
            {shortcutError && <p role="alert">{shortcutError}</p>}
            <div className="standalone-modal-actions">
              <button type="button" onClick={() => setModal(null)}>
                Cancel
              </button>
              <button type="submit">Save shortcut</button>
            </div>
          </form>
        </div>
      )}
    </main>
  )
}

export default StandaloneHome
