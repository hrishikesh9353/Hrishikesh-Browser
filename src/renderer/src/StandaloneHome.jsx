import { useEffect, useState } from 'react'
import mark from '../../../build/icon.svg'
import wordmark from './assets/hrishikesh-wordmark.png'
import { supabase, supabaseAuthConfigured } from './auth/supabase'
import './assets/standalone.css'

const defaultShortcuts = [
  { name: 'Google', url: 'https://www.google.com/' },
  { name: 'YouTube', url: 'https://www.youtube.com/' },
  { name: 'Gmail', url: 'https://mail.google.com/' }
]

function StandaloneHome() {
  const [query, setQuery] = useState('')
  const [user, setUser] = useState(null)
  const [accountOpen, setAccountOpen] = useState(false)
  const [authMessage, setAuthMessage] = useState('')
  const [shortcuts] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('hrx-standalone-shortcuts') || 'null')
      return Array.isArray(saved) ? saved : defaultShortcuts
    } catch {
      return defaultShortcuts
    }
  })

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
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setAccountOpen(false)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => {
      active = false
      data.subscription.unsubscribe()
      window.removeEventListener('keydown', closeOnEscape)
    }
  }, [])

  const signIn = async () => {
    if (!supabaseAuthConfigured || !supabase) {
      setAuthMessage('Google sign-in is not configured for this deployment yet.')
      return
    }
    setAuthMessage('')
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: `${window.location.origin}${window.location.pathname}` }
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

  const submitSearch = (event) => {
    event.preventDefault()
    const value = query.trim()
    if (!value) return
    const target = /^https?:\/\//i.test(value)
      ? value
      : value.includes('.') && !value.includes(' ')
        ? `https://${value}`
        : `https://www.google.com/search?q=${encodeURIComponent(value)}`
    window.open(target, '_blank', 'noopener,noreferrer')
  }

  return (
    <main className="standalone-home">
      <header className="standalone-bar">
        <img src={mark} alt="" />
        <span>HRISHIKESH</span>
        <i>GAMING BROWSER</i>
        <div className="standalone-actions">
          <b>WEB EDITION</b>
          {user ? (
            <button
              className="standalone-account-trigger"
              type="button"
              aria-label="Open Hrishikesh account menu"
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
        <img className="standalone-wordmark" src={wordmark} alt="Hrishikesh" />
        <p className="standalone-tag">YOUR NEXT TAB. YOUR OWN TERRITORY.</p>
        {authMessage && (
          <p className="standalone-auth-message" role="status">
            {authMessage}
          </p>
        )}
        <form className="standalone-search" onSubmit={submitSearch}>
          <span aria-hidden="true">⌕</span>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search or enter a web address"
            aria-label="Search or enter a web address"
          />
          <button type="submit">GO</button>
        </form>
        <nav className="standalone-shortcuts" aria-label="Shortcuts">
          {shortcuts.map((item) => (
            <a href={item.url} target="_blank" rel="noreferrer" key={item.url}>
              <span>{item.name.slice(0, 1)}</span>
              <b>{item.name}</b>
            </a>
          ))}
        </nav>
        <aside className="standalone-runtime-note">
          <strong>Web and Android preview</strong>
          <span>
            This build opens websites in a separate browser tab. The multi-tab desktop engine and
            Windows system controls are available in the Windows app.
          </span>
        </aside>
      </section>
    </main>
  )
}

export default StandaloneHome
