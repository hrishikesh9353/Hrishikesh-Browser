import http from 'node:http'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

function loadLocalEnvironment() {
  try {
    const envPath = new URL('./.env.local', import.meta.url)
    const contents = readFileSync(fileURLToPath(envPath), 'utf8')
    for (const line of contents.split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/)
      if (!match || process.env[match[1]] !== undefined) continue
      let value = match[2]
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1)
      }
      process.env[match[1]] = value
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

loadLocalEnvironment()

const port = Number(process.env.PORT) || 3000
const host = process.env.HOST || '0.0.0.0'
const allowedOrigins = new Set(
  (process.env.ALLOWED_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
)
const limits = new Map()
const maxBodyBytes = 1024 * 1024
const planLimits = {
  free: Number(process.env.HRX_FREE_DAILY_LIMIT) || 25,
  go: Number(process.env.HRX_GO_DAILY_LIMIT) || 250,
  pro: Number(process.env.HRX_PRO_DAILY_LIMIT) || 1000
}

function send(response, status, payload) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  })
  response.end(JSON.stringify(payload))
}

function cors(request, response) {
  const origin = request.headers.origin
  if (origin && allowedOrigins.has(origin)) {
    response.setHeader('access-control-allow-origin', origin)
    response.setHeader('vary', 'Origin')
  }
  response.setHeader('access-control-allow-methods', 'GET,POST,PUT,OPTIONS')
  response.setHeader('access-control-allow-headers', 'authorization,content-type')
}

async function readBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > maxBodyBytes)
      throw Object.assign(new Error('Request is too large.'), { status: 413 })
    chunks.push(chunk)
  }
  if (!size) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw Object.assign(new Error('Request body must be valid JSON.'), { status: 400 })
  }
}

function configured() {
  return Boolean(
    process.env.SUPABASE_URL &&
    process.env.SUPABASE_PUBLISHABLE_KEY &&
    process.env.SUPABASE_SECRET_KEY
  )
}

function supabaseUrl(path) {
  return `${process.env.SUPABASE_URL.replace(/\/$/, '')}${path}`
}

async function supabaseRequest(path, options = {}) {
  const response = await fetch(supabaseUrl(path), {
    ...options,
    headers: {
      apikey: process.env.SUPABASE_SECRET_KEY,
      authorization: `Bearer ${process.env.SUPABASE_SECRET_KEY}`,
      'content-type': 'application/json',
      ...(options.headers || {})
    },
    signal: AbortSignal.timeout(12000)
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`Database request failed (${response.status}).`)
  return text ? JSON.parse(text) : null
}

async function authenticate(request) {
  const token = request.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1]
  if (!token) return null
  const response = await fetch(supabaseUrl('/auth/v1/user'), {
    headers: {
      apikey: process.env.SUPABASE_PUBLISHABLE_KEY,
      authorization: `Bearer ${token}`
    },
    signal: AbortSignal.timeout(8000)
  })
  if (!response.ok) return null
  const user = await response.json()
  return typeof user.id === 'string' ? user : null
}

function allowRequests(userId, key, maximum, windowMs = 60_000) {
  const now = Date.now()
  const id = `${userId}:${key}`
  const record = limits.get(id)
  if (!record || now - record.startedAt >= windowMs) {
    limits.set(id, { startedAt: now, count: 1 })
    return true
  }
  record.count += 1
  return record.count <= maximum
}

function requireAiConfiguration() {
  if (!process.env.HRX_AI_URL) {
    const error = new Error('HRX AI is not connected to a hosted model yet.')
    error.status = 503
    throw error
  }
}

async function getPlan(userId) {
  const query = new URLSearchParams({ user_id: `eq.${userId}`, select: 'plan' })
  const rows = await supabaseRequest(`/rest/v1/hrx_user_plans?${query}`)
  const plan = rows?.[0]?.plan
  return ['go', 'pro'].includes(plan) ? plan : 'free'
}

async function consumeAiUsage(userId, plan, feature = 'chat') {
  const limit = planLimits[plan] || planLimits.free
  const result = await supabaseRequest('/rest/v1/rpc/consume_hrx_ai_usage', {
    method: 'POST',
    body: JSON.stringify({ p_user_id: userId, p_daily_limit: limit, p_feature: feature })
  })
  if (result !== true) {
    const error = new Error(`Daily ${feature} limit reached for the ${plan} plan.`)
    error.status = 429
    throw error
  }
}

async function tavilySearch(query, options = {}) {
  if (!process.env.TAVILY_API_KEY) {
    const error = new Error(
      'Web search is not configured. Add TAVILY_API_KEY to the backend environment.'
    )
    error.status = 503
    throw error
  }
  const response = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      api_key: process.env.TAVILY_API_KEY,
      query,
      search_depth: options.depth || 'basic',
      max_results: options.maxResults || 5,
      include_answer: false,
      include_raw_content: false
    }),
    signal: options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(30_000)])
      : AbortSignal.timeout(30_000)
  })
  if (!response.ok) throw new Error(`Search provider returned ${response.status}.`)
  const data = await response.json()
  return (Array.isArray(data.results) ? data.results : [])
    .map((result) => ({
      title: String(result.title || '').slice(0, 300),
      url: String(result.url || '').slice(0, 2048),
      content: String(result.content || '').slice(0, 4000),
      score: Number(result.score) || 0,
      publishedDate: result.published_date || null
    }))
    .filter((result) => result.title && /^https:\/\//i.test(result.url))
}

function razorpayConfigured() {
  return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET)
}

async function createRazorpayOrder({ userId, plan }) {
  const prices = { go: 19900, pro: 49900 }
  const amount = prices[plan]
  if (!amount) throw Object.assign(new Error('Choose the Go or Pro plan.'), { status: 400 })
  if (!razorpayConfigured()) {
    throw Object.assign(
      new Error(
        'Razorpay is not configured. Add test-mode key ID and secret to the backend environment.'
      ),
      { status: 503 }
    )
  }
  const credentials = Buffer.from(
    `${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`
  ).toString('base64')
  const response = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: { authorization: `Basic ${credentials}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      amount,
      currency: 'INR',
      receipt: `hrx_${userId.slice(0, 8)}_${Date.now()}`,
      notes: { user_id: userId, plan }
    }),
    signal: AbortSignal.timeout(20_000)
  })
  const order = await response.json().catch(() => ({}))
  if (!response.ok || !order.id) throw new Error('Razorpay could not create the test order.')
  return {
    id: order.id,
    amount: order.amount,
    currency: order.currency,
    keyId: process.env.RAZORPAY_KEY_ID
  }
}

function verifyRazorpaySignature(orderId, paymentId, signature) {
  if (!razorpayConfigured()) return false
  const expected = createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest()
  let supplied
  try {
    supplied = Buffer.from(signature, 'hex')
  } catch {
    return false
  }
  return supplied.length === expected.length && timingSafeEqual(supplied, expected)
}

async function handle(request, response) {
  cors(request, response)
  if (request.method === 'OPTIONS') {
    response.writeHead(204)
    response.end()
    return
  }

  const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`)
  if (request.method === 'GET' && url.pathname === '/health') {
    send(response, 200, {
      status: 'ok',
      databaseConfigured: configured(),
      aiConfigured: Boolean(process.env.HRX_AI_URL)
    })
    return
  }

  if (!configured()) {
    send(response, 503, {
      error: 'Backend setup is incomplete. Configure the Supabase environment.'
    })
    return
  }

  let user
  try {
    user = await authenticate(request)
  } catch {
    send(response, 503, { error: 'Could not verify the account. Try again shortly.' })
    return
  }
  if (!user) {
    send(response, 401, { error: 'Sign in to Hrishikesh to continue.' })
    return
  }

  try {
    if (url.pathname === '/api/profile' && request.method === 'GET') {
      const query = new URLSearchParams({ user_id: `eq.${user.id}`, select: 'data' })
      const rows = await supabaseRequest(`/rest/v1/browser_profiles?${query}`)
      send(response, 200, { profile: rows?.[0]?.data || null })
      return
    }

    if (url.pathname === '/api/profile' && request.method === 'PUT') {
      const body = await readBody(request)
      if (!body.profile || typeof body.profile !== 'object' || Array.isArray(body.profile)) {
        send(response, 400, { error: 'A profile object is required.' })
        return
      }
      const query = new URLSearchParams({ on_conflict: 'user_id' })
      await supabaseRequest(`/rest/v1/browser_profiles?${query}`, {
        method: 'POST',
        headers: { prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          user_id: user.id,
          data: body.profile,
          updated_at: new Date().toISOString()
        })
      })
      send(response, 200, { ok: true })
      return
    }

    if (url.pathname === '/api/plan' && request.method === 'GET') {
      let plan = 'free'
      let schemaReady = true
      try {
        plan = await getPlan(user.id)
      } catch {
        schemaReady = false
      }
      send(response, 200, {
        plan,
        limits: planLimits,
        razorpayConfigured: razorpayConfigured(),
        schemaReady
      })
      return
    }

    if (url.pathname === '/api/ai/conversations' && request.method === 'GET') {
      const rows = await supabaseRequest(
        `/rest/v1/hrx_ai_conversations?${new URLSearchParams({ user_id: `eq.${user.id}`, select: 'conversation', order: 'updated_at.desc', limit: '100' })}`
      )
      send(response, 200, { conversations: rows.map((row) => row.conversation) })
      return
    }
    if (url.pathname === '/api/ai/conversations' && request.method === 'PUT') {
      const body = await readBody(request)
      const conversations = Array.isArray(body.conversations)
        ? body.conversations.slice(0, 100)
        : []
      const safe = conversations
        .filter(
          (item) =>
            typeof item?.id === 'string' &&
            Array.isArray(item.messages) &&
            item.messages.length <= 200
        )
        .map((item) => ({ ...item, id: item.id.slice(0, 80) }))
      await supabaseRequest('/rest/v1/rpc/replace_hrx_ai_conversations', {
        method: 'POST',
        body: JSON.stringify({ p_user_id: user.id, p_conversations: safe })
      })
      send(response, 200, { ok: true, saved: safe.length })
      return
    }

    if (url.pathname === '/api/plan/order' && request.method === 'POST') {
      const body = await readBody(request)
      const order = await createRazorpayOrder({ userId: user.id, plan: body.plan })
      send(response, 201, order)
      return
    }

    if (url.pathname === '/api/plan/verify' && request.method === 'POST') {
      const body = await readBody(request)
      const { orderId, paymentId, signature, plan } = body
      if (
        !['go', 'pro'].includes(plan) ||
        !/^order_[\w]+$/.test(orderId || '') ||
        !/^pay_[\w]+$/.test(paymentId || '') ||
        !verifyRazorpaySignature(orderId, paymentId, signature || '')
      ) {
        send(response, 400, { error: 'Payment verification failed. The plan was not changed.' })
        return
      }
      const paymentResponse = await fetch(
        `https://api.razorpay.com/v1/orders/${encodeURIComponent(orderId)}`,
        {
          headers: {
            authorization: `Basic ${Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64')}`
          },
          signal: AbortSignal.timeout(15000)
        }
      )
      const order = await paymentResponse.json().catch(() => ({}))
      if (
        !paymentResponse.ok ||
        order.notes?.user_id !== user.id ||
        order.notes?.plan !== plan ||
        order.status !== 'paid'
      ) {
        send(response, 400, { error: 'Payment is not confirmed for this account.' })
        return
      }
      await supabaseRequest('/rest/v1/hrx_user_plans?on_conflict=user_id', {
        method: 'POST',
        headers: { prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({ user_id: user.id, plan, updated_at: new Date().toISOString() })
      })
      send(response, 200, { ok: true, plan })
      return
    }

    if (url.pathname === '/api/search' && request.method === 'POST') {
      const controller = new AbortController()
      response.on('close', () => {
        if (!response.writableEnded) controller.abort()
      })
      const body = await readBody(request)
      const query = typeof body.query === 'string' ? body.query.trim().slice(0, 500) : ''
      if (!query) {
        send(response, 400, { error: 'Enter a search query.' })
        return
      }
      const plan = await getPlan(user.id)
      if (plan === 'free') {
        send(response, 403, { error: 'Web search is available on Go and Pro plans.' })
        return
      }
      await consumeAiUsage(user.id, plan, 'search')
      send(response, 200, {
        results: await tavilySearch(query, { maxResults: 5, signal: controller.signal })
      })
      return
    }

    if (url.pathname === '/api/ai/deep-research' && request.method === 'POST') {
      const controller = new AbortController()
      response.on('close', () => {
        if (!response.writableEnded) controller.abort()
      })
      const body = await readBody(request)
      const query = typeof body.query === 'string' ? body.query.trim().slice(0, 500) : ''
      if (!query) {
        send(response, 400, { error: 'Enter a research question.' })
        return
      }
      const plan = await getPlan(user.id)
      if (plan !== 'pro') {
        send(response, 403, { error: 'Deep research is available on the Pro plan.' })
        return
      }
      await consumeAiUsage(user.id, plan, 'research')
      const queries = [query, `${query} latest evidence`, `${query} risks and alternatives`]
      const batches = await Promise.all(
        queries.map((item) =>
          tavilySearch(item, { depth: 'advanced', maxResults: 5, signal: controller.signal })
        )
      )
      const sources = [...new Map(batches.flat().map((item) => [item.url, item])).values()].slice(
        0,
        12
      )
      let report = ''
      if (process.env.HRX_AI_URL && sources.length) {
        const sourceText = sources
          .map((item) => `${item.title}\n${item.url}\n${item.content}`)
          .join('\n\n')
        const modelResponse = await fetch(process.env.HRX_AI_URL, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(process.env.HRX_AI_API_KEY
              ? { authorization: `Bearer ${process.env.HRX_AI_API_KEY}` }
              : {})
          },
          body: JSON.stringify({
            model: process.env.HRX_AI_MODEL || 'hrx-default',
            stream: false,
            messages: [
              {
                role: 'system',
                content:
                  'Write a structured research report. Separate findings, caveats, and open questions. Cite sources using their URLs. Do not invent facts.'
              },
              { role: 'user', content: `Question: ${query}\n\nResearch material:\n${sourceText}` }
            ]
          }),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120000)])
        })
        const data = await modelResponse.json().catch(() => ({}))
        if (modelResponse.ok)
          report = data.choices?.[0]?.message?.content || data.message?.content || ''
      }
      send(response, 200, { report, sources, searchesCompleted: queries.length })
      return
    }

    if (url.pathname === '/api/ai/chat' && request.method === 'POST') {
      if (!allowRequests(user.id, 'chat', 10)) {
        send(response, 429, { error: 'Too many messages. Please wait a minute and try again.' })
        return
      }
      const plan = await getPlan(user.id)
      await consumeAiUsage(user.id, plan, 'chat')
      requireAiConfiguration()
      const body = await readBody(request)
      const messages = Array.isArray(body.messages)
        ? body.messages
            .slice(-20)
            .filter(
              (item) =>
                ['user', 'assistant'].includes(item?.role) && typeof item.content === 'string'
            )
            .map((item) => ({ role: item.role, content: item.content.slice(0, 5000) }))
        : []
      const latestQuestion = [...messages].reverse().find((item) => item.role === 'user')
      if (!latestQuestion) {
        send(response, 400, { error: 'Enter a message for HRX AI.' })
        return
      }
      const modelResponse = await fetch(process.env.HRX_AI_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(process.env.HRX_AI_API_KEY
            ? { authorization: `Bearer ${process.env.HRX_AI_API_KEY}` }
            : {})
        },
        body: JSON.stringify({
          model: process.env.HRX_AI_MODEL || 'hrx-default',
          messages,
          stream: false
        }),
        signal: AbortSignal.timeout(120_000)
      })
      const modelData = await modelResponse.json().catch(() => ({}))
      if (!modelResponse.ok) {
        send(response, 502, { error: 'The configured AI service could not answer.' })
        return
      }
      const answer = modelData.choices?.[0]?.message?.content || modelData.message?.content || ''
      if (!answer) {
        send(response, 502, { error: 'The AI service returned an empty answer.' })
        return
      }
      const records = [
        { user_id: user.id, role: 'user', content: latestQuestion.content },
        {
          user_id: user.id,
          role: 'assistant',
          content: answer,
          model: modelData.model || process.env.HRX_AI_MODEL || 'hrx-default'
        }
      ]
      await supabaseRequest('/rest/v1/hrx_ai_messages', {
        method: 'POST',
        headers: { prefer: 'return=minimal' },
        body: JSON.stringify(records)
      })
      send(response, 200, { answer })
      return
    }

    if (url.pathname === '/api/support' && request.method === 'POST') {
      if (!allowRequests(user.id, 'support', 5)) {
        send(response, 429, { error: 'Please wait before sending another report.' })
        return
      }
      const body = await readBody(request)
      const title = typeof body.title === 'string' ? body.title.trim().slice(0, 120) : ''
      const message = typeof body.message === 'string' ? body.message.trim().slice(0, 5000) : ''
      if (!title || !message) {
        send(response, 400, { error: 'Add a short title and describe the problem.' })
        return
      }
      const rows = await supabaseRequest('/rest/v1/support_tickets', {
        method: 'POST',
        headers: { prefer: 'return=representation' },
        body: JSON.stringify({ user_id: user.id, email: user.email || null, title, message })
      })
      send(response, 201, { ok: true, ticketId: rows?.[0]?.id || null })
      return
    }

    if (url.pathname === '/api/support' && request.method === 'GET') {
      const admins = (process.env.SUPPORT_ADMIN_EMAILS || '')
        .split(',')
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean)
      if (!user.email || !admins.includes(user.email.toLowerCase())) {
        send(response, 403, { error: 'Admin access is required.' })
        return
      }
      const query = new URLSearchParams({ select: '*', order: 'created_at.desc', limit: '100' })
      const tickets = await supabaseRequest(`/rest/v1/support_tickets?${query}`)
      send(response, 200, { tickets })
      return
    }

    send(response, 404, { error: 'That backend route was not found.' })
  } catch (error) {
    const status = Number.isInteger(error.status) ? error.status : 503
    if (status >= 500) console.error(`[backend] ${url.pathname}: ${error.message}`)
    send(response, status, {
      error: status >= 500 ? 'The backend could not finish that request.' : error.message
    })
  }
}

http
  .createServer((request, response) => {
    void handle(request, response).catch((error) => {
      console.error(`[backend] request failed: ${error.message}`)
      if (!response.headersSent) send(response, 500, { error: 'Unexpected backend error.' })
      else response.end()
    })
  })
  .listen(port, host, () => {
    console.log(`Hrishikesh API listening on ${host}:${port}`)
  })
