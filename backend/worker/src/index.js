import { Hono } from 'hono'
import { cors } from 'hono/cors'

const app = new Hono()
const requestLimits = new Map()
const MAX_BODY_BYTES = 1024 * 1024

function json(c, status, payload) {
  return c.json(payload, status, {
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  })
}

function configured(env) {
  return Boolean(env.SUPABASE_URL && env.SUPABASE_PUBLISHABLE_KEY && env.SUPABASE_SECRET_KEY)
}

function supabaseUrl(env, path) {
  if (!env.SUPABASE_URL) throw new Error('Supabase is not configured.')
  return `${env.SUPABASE_URL.replace(/\/$/, '')}${path}`
}

async function supabaseRequest(env, path, options = {}) {
  const response = await fetch(supabaseUrl(env, path), {
    ...options,
    headers: {
      apikey: env.SUPABASE_SECRET_KEY,
      authorization: `Bearer ${env.SUPABASE_SECRET_KEY}`,
      'content-type': 'application/json',
      ...(options.headers || {})
    },
    signal: options.signal || AbortSignal.timeout(12_000)
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`Database request failed (${response.status}).`)
  return text ? JSON.parse(text) : null
}

async function authenticate(c, env) {
  const token = c.req.header('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]
  if (!token) return null
  const response = await fetch(supabaseUrl(env, '/auth/v1/user'), {
    headers: {
      apikey: env.SUPABASE_PUBLISHABLE_KEY,
      authorization: `Bearer ${token}`
    },
    signal: AbortSignal.timeout(8_000)
  })
  if (!response.ok) return null
  const user = await response.json()
  return typeof user.id === 'string' ? user : null
}

async function requestBody(c) {
  const declaredSize = Number(c.req.header('content-length') || 0)
  if (declaredSize > MAX_BODY_BYTES)
    throw Object.assign(new Error('Request is too large.'), { status: 413 })
  const reader = c.req.raw.body?.getReader()
  if (!reader) return {}
  const chunks = []
  let byteLength = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    byteLength += value.byteLength
    if (byteLength > MAX_BODY_BYTES) {
      await reader.cancel()
      throw Object.assign(new Error('Request is too large.'), { status: 413 })
    }
    chunks.push(value)
  }
  if (!byteLength) return {}
  const bytes = new Uint8Array(byteLength)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw Object.assign(new Error('Request body must be valid JSON.'), { status: 400 })
  }
}

function rateAllowed(userId, key, maximum, windowMs = 60_000) {
  const now = Date.now()
  const id = `${userId}:${key}`
  const record = requestLimits.get(id)
  if (!record || now - record.startedAt >= windowMs) {
    if (requestLimits.size > 5000) {
      for (const [entryId, entry] of requestLimits) {
        if (now - entry.startedAt >= windowMs) requestLimits.delete(entryId)
      }
      if (requestLimits.size > 5000) requestLimits.clear()
    }
    requestLimits.set(id, { startedAt: now, count: 1 })
    return true
  }
  record.count += 1
  return record.count <= maximum
}

function limits(env) {
  return {
    free: Number(env.HRX_FREE_DAILY_LIMIT) || 25,
    go: Number(env.HRX_GO_DAILY_LIMIT) || 250,
    pro: Number(env.HRX_PRO_DAILY_LIMIT) || 1000
  }
}

async function getPlan(env, userId) {
  const query = new URLSearchParams({ user_id: `eq.${userId}`, select: 'plan' })
  const rows = await supabaseRequest(env, `/rest/v1/hrx_user_plans?${query}`)
  const plan = rows?.[0]?.plan
  return ['go', 'pro'].includes(plan) ? plan : 'free'
}

async function consumeUsage(env, userId, plan, feature) {
  const result = await supabaseRequest(env, '/rest/v1/rpc/consume_hrx_ai_usage', {
    method: 'POST',
    body: JSON.stringify({
      p_user_id: userId,
      p_daily_limit: limits(env)[plan] || limits(env).free,
      p_feature: feature
    })
  })
  if (result !== true)
    throw Object.assign(new Error(`Daily ${feature} limit reached for the ${plan} plan.`), {
      status: 429
    })
}

async function tavilySearch(env, query, options = {}) {
  if (!env.TAVILY_API_KEY)
    throw Object.assign(new Error('Web search is not configured.'), { status: 503 })
  const response = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      api_key: env.TAVILY_API_KEY,
      query,
      search_depth: options.depth || 'basic',
      max_results: options.maxResults || 5,
      include_answer: false,
      include_raw_content: false
    }),
    signal: AbortSignal.any([
      options.signal || new AbortController().signal,
      AbortSignal.timeout(25_000)
    ])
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

function razorpayConfigured(env) {
  return Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET)
}

async function createRazorpayOrder(env, userId, plan) {
  const amount = { go: 19_900, pro: 49_900 }[plan]
  if (!amount) throw Object.assign(new Error('Choose the Go or Pro plan.'), { status: 400 })
  if (!razorpayConfigured(env))
    throw Object.assign(new Error('Razorpay is not configured.'), { status: 503 })
  const credentials = btoa(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`)
  const response = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: { authorization: `Basic ${credentials}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      amount,
      currency: 'INR',
      receipt: `hrx_${userId.slice(0, 8)}_${Date.now()}`,
      notes: { user_id: userId, plan }
    }),
    signal: AbortSignal.timeout(15_000)
  })
  const order = await response.json().catch(() => ({}))
  if (!response.ok || !order.id) throw new Error('Razorpay could not create the test order.')
  return {
    id: order.id,
    amount: order.amount,
    currency: order.currency,
    keyId: env.RAZORPAY_KEY_ID
  }
}

function hexToBytes(hex) {
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2) return null
  return Uint8Array.from(hex.match(/.{2}/g), (byte) => Number.parseInt(byte, 16))
}

async function verifyRazorpaySignature(env, orderId, paymentId, signature) {
  if (!razorpayConfigured(env)) return false
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(env.RAZORPAY_KEY_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const expected = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${orderId}|${paymentId}`))
  )
  const supplied = hexToBytes(signature)
  if (!supplied || supplied.length !== expected.length) return false
  let difference = 0
  for (let index = 0; index < expected.length; index += 1)
    difference |= expected[index] ^ supplied[index]
  return difference === 0
}

async function callModel(env, messages, signal) {
  if (env.AI) {
    const model = env.HRX_AI_MODEL || '@cf/meta/llama-3.3-70b-instruct-fp8-fast'
    const result = await env.AI.run(
      model,
      {
        messages,
        max_tokens: Number(env.HRX_AI_MAX_TOKENS) || 1024
      },
      signal ? { signal } : undefined
    )
    const answer = typeof result?.response === 'string' ? result.response : ''
    return { data: result, answer, model }
  }

  if (!env.HRX_AI_URL)
    throw Object.assign(new Error('Hosted Hrishikesh AI is not configured.'), { status: 503 })
  const response = await fetch(env.HRX_AI_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(env.HRX_AI_API_KEY ? { authorization: `Bearer ${env.HRX_AI_API_KEY}` } : {})
    },
    body: JSON.stringify({ model: env.HRX_AI_MODEL || 'hrx-default', stream: false, messages }),
    signal: AbortSignal.any([signal || new AbortController().signal, AbortSignal.timeout(25_000)])
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok)
    throw Object.assign(new Error('The configured AI service could not answer.'), { status: 502 })
  return {
    data,
    answer: data.choices?.[0]?.message?.content || data.message?.content || '',
    model: data.model || env.HRX_AI_MODEL || 'hrx-default'
  }
}

function aiConfigured(env) {
  return Boolean(env.AI || env.HRX_AI_URL)
}

function isAuthorizedOrigin(origin, env) {
  if (!origin) return true
  const configuredOrigins = [env.ALLOWED_ORIGINS, env.PAGES_ORIGIN]
    .filter(Boolean)
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter(Boolean)
  return (
    configuredOrigins.includes(origin) ||
    (env.NODE_ENV === 'development' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))
  )
}

app.use('*', async (c, next) => {
  const origin = c.req.header('origin')
  if (origin && !isAuthorizedOrigin(origin, c.env))
    return json(c, 403, { error: 'This origin is not allowed.' })
  return cors({
    origin: (requestOrigin) => (isAuthorizedOrigin(requestOrigin, c.env) ? requestOrigin : ''),
    allowMethods: ['GET', 'POST', 'PUT', 'OPTIONS'],
    allowHeaders: ['authorization', 'content-type'],
    maxAge: 600
  })(c, next)
})

app.get('/health', (c) =>
  json(c, 200, {
    status: 'ok',
    databaseConfigured: configured(c.env),
    aiConfigured: aiConfigured(c.env)
  })
)
app.get('/api/health', (c) => json(c, 200, { ok: true, databaseConfigured: configured(c.env) }))

app.use('/api/*', async (c, next) => {
  if (!configured(c.env))
    return json(c, 503, {
      error: 'Backend setup is incomplete. Configure the Supabase environment.'
    })
  try {
    const user = await authenticate(c, c.env)
    if (!user) return json(c, 401, { error: 'Sign in to Hrishikesh to continue.' })
    c.set('user', user)
    return next()
  } catch {
    return json(c, 503, { error: 'Could not verify the account. Try again shortly.' })
  }
})

app.get('/api/profile', async (c) => {
  const user = c.get('user')
  const query = new URLSearchParams({ user_id: `eq.${user.id}`, select: 'data' })
  const rows = await supabaseRequest(c.env, `/rest/v1/browser_profiles?${query}`)
  return json(c, 200, { profile: rows?.[0]?.data || null })
})

app.put('/api/profile', async (c) => {
  const user = c.get('user')
  const body = await requestBody(c)
  if (!body.profile || typeof body.profile !== 'object' || Array.isArray(body.profile)) {
    return json(c, 400, { error: 'A profile object is required.' })
  }
  const query = new URLSearchParams({ on_conflict: 'user_id' })
  await supabaseRequest(c.env, `/rest/v1/browser_profiles?${query}`, {
    method: 'POST',
    headers: { prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({
      user_id: user.id,
      data: body.profile,
      updated_at: new Date().toISOString()
    })
  })
  return json(c, 200, { ok: true })
})

app.get('/api/plan', async (c) => {
  let plan = 'free'
  let schemaReady = true
  try {
    plan = await getPlan(c.env, c.get('user').id)
  } catch {
    schemaReady = false
  }
  return json(c, 200, {
    plan,
    limits: limits(c.env),
    razorpayConfigured: razorpayConfigured(c.env),
    schemaReady
  })
})

app.get('/api/ai/conversations', async (c) => {
  const query = new URLSearchParams({
    user_id: `eq.${c.get('user').id}`,
    select: 'conversation',
    order: 'updated_at.desc',
    limit: '100'
  })
  const rows = await supabaseRequest(c.env, `/rest/v1/hrx_ai_conversations?${query}`)
  return json(c, 200, { conversations: rows.map((row) => row.conversation) })
})

app.put('/api/ai/conversations', async (c) => {
  const body = await requestBody(c)
  const conversations = Array.isArray(body.conversations) ? body.conversations.slice(0, 100) : []
  const safe = conversations
    .filter(
      (item) =>
        typeof item?.id === 'string' && Array.isArray(item.messages) && item.messages.length <= 200
    )
    .map((item) => ({ ...item, id: item.id.slice(0, 80) }))
  await supabaseRequest(c.env, '/rest/v1/rpc/replace_hrx_ai_conversations', {
    method: 'POST',
    body: JSON.stringify({ p_user_id: c.get('user').id, p_conversations: safe })
  })
  return json(c, 200, { ok: true, saved: safe.length })
})

app.post('/api/plan/order', async (c) => {
  const body = await requestBody(c)
  return json(c, 201, await createRazorpayOrder(c.env, c.get('user').id, body.plan))
})

app.post('/api/plan/verify', async (c) => {
  const { orderId, paymentId, signature, plan } = await requestBody(c)
  if (
    !['go', 'pro'].includes(plan) ||
    !/^order_[\w]+$/.test(orderId || '') ||
    !/^pay_[\w]+$/.test(paymentId || '') ||
    !(await verifyRazorpaySignature(c.env, orderId, paymentId, signature || ''))
  ) {
    return json(c, 400, { error: 'Payment verification failed. The plan was not changed.' })
  }
  const auth = btoa(`${c.env.RAZORPAY_KEY_ID}:${c.env.RAZORPAY_KEY_SECRET}`)
  const response = await fetch(
    `https://api.razorpay.com/v1/orders/${encodeURIComponent(orderId)}`,
    {
      headers: { authorization: `Basic ${auth}` },
      signal: AbortSignal.timeout(12_000)
    }
  )
  const order = await response.json().catch(() => ({}))
  if (
    !response.ok ||
    order.notes?.user_id !== c.get('user').id ||
    order.notes?.plan !== plan ||
    order.status !== 'paid'
  ) {
    return json(c, 400, { error: 'Payment is not confirmed for this account.' })
  }
  await supabaseRequest(c.env, '/rest/v1/hrx_user_plans?on_conflict=user_id', {
    method: 'POST',
    headers: { prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ user_id: c.get('user').id, plan, updated_at: new Date().toISOString() })
  })
  return json(c, 200, { ok: true, plan })
})

app.post('/api/search', async (c) => {
  const user = c.get('user')
  const body = await requestBody(c)
  const query = typeof body.query === 'string' ? body.query.trim().slice(0, 500) : ''
  if (!query) return json(c, 400, { error: 'Enter a search query.' })
  const plan = await getPlan(c.env, user.id)
  if (plan === 'free')
    return json(c, 403, { error: 'Web search is available on Go and Pro plans.' })
  await consumeUsage(c.env, user.id, plan, 'search')
  return json(c, 200, {
    results: await tavilySearch(c.env, query, { maxResults: 5, signal: c.req.raw.signal })
  })
})

app.post('/api/ai/deep-research', async (c) => {
  const user = c.get('user')
  const body = await requestBody(c)
  const query = typeof body.query === 'string' ? body.query.trim().slice(0, 500) : ''
  if (!query) return json(c, 400, { error: 'Enter a research question.' })
  const plan = await getPlan(c.env, user.id)
  if (plan !== 'pro') return json(c, 403, { error: 'Deep research is available on the Pro plan.' })
  await consumeUsage(c.env, user.id, plan, 'research')
  const searches = [query, `${query} latest evidence`, `${query} risks and alternatives`]
  const batches = await Promise.all(
    searches.map((item) =>
      tavilySearch(c.env, item, { depth: 'advanced', maxResults: 5, signal: c.req.raw.signal })
    )
  )
  const sources = [...new Map(batches.flat().map((item) => [item.url, item])).values()].slice(0, 12)
  let report = ''
  if (aiConfigured(c.env) && sources.length) {
    const material = sources
      .map((item) => `${item.title}\n${item.url}\n${item.content}`)
      .join('\n\n')
    const result = await callModel(
      c.env,
      [
        {
          role: 'system',
          content:
            'Write a structured research report. Separate findings, caveats, and open questions. Cite sources using their URLs. Do not invent facts.'
        },
        { role: 'user', content: `Question: ${query}\n\nResearch material:\n${material}` }
      ],
      c.req.raw.signal
    )
    report = result.answer
  }
  return json(c, 200, { report, sources, searchesCompleted: searches.length })
})

app.post('/api/ai/chat', async (c) => {
  const user = c.get('user')
  if (!rateAllowed(user.id, 'chat', 10))
    return json(c, 429, { error: 'Too many messages. Please wait a minute and try again.' })
  const plan = await getPlan(c.env, user.id)
  await consumeUsage(c.env, user.id, plan, 'chat')
  if (!aiConfigured(c.env))
    return json(c, 503, { error: 'Hosted Hrishikesh AI is not configured.' })
  const body = await requestBody(c)
  const messages = Array.isArray(body.messages)
    ? body.messages
        .slice(-20)
        .filter(
          (item) => ['user', 'assistant'].includes(item?.role) && typeof item.content === 'string'
        )
        .map((item) => ({ role: item.role, content: item.content.slice(0, 5000) }))
    : []
  const latestQuestion = [...messages].reverse().find((item) => item.role === 'user')
  if (!latestQuestion) return json(c, 400, { error: 'Enter a message for HRX AI.' })
  const { data, answer, model } = await callModel(c.env, messages, c.req.raw.signal)
  if (!answer) return json(c, 502, { error: 'The AI service returned an empty answer.' })
  await supabaseRequest(c.env, '/rest/v1/hrx_ai_messages', {
    method: 'POST',
    headers: { prefer: 'return=minimal' },
    body: JSON.stringify([
      { user_id: user.id, role: 'user', content: latestQuestion.content },
      {
        user_id: user.id,
        role: 'assistant',
        content: answer,
        model: data.model || model || c.env.HRX_AI_MODEL || 'hrx-default'
      }
    ])
  })
  return json(c, 200, { answer })
})

app.post('/api/support', async (c) => {
  const user = c.get('user')
  if (!rateAllowed(user.id, 'support', 5))
    return json(c, 429, { error: 'Please wait before sending another report.' })
  const body = await requestBody(c)
  const title = typeof body.title === 'string' ? body.title.trim().slice(0, 120) : ''
  const message = typeof body.message === 'string' ? body.message.trim().slice(0, 5000) : ''
  if (!title || !message)
    return json(c, 400, { error: 'Add a short title and describe the problem.' })
  const rows = await supabaseRequest(c.env, '/rest/v1/support_tickets', {
    method: 'POST',
    headers: { prefer: 'return=representation' },
    body: JSON.stringify({ user_id: user.id, email: user.email || null, title, message })
  })
  return json(c, 201, { ok: true, ticketId: rows?.[0]?.id || null })
})

app.get('/api/support', async (c) => {
  const admins = (c.env.SUPPORT_ADMIN_EMAILS || '')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean)
  const user = c.get('user')
  if (!user.email || !admins.includes(user.email.toLowerCase()))
    return json(c, 403, { error: 'Admin access is required.' })
  const query = new URLSearchParams({ select: '*', order: 'created_at.desc', limit: '100' })
  return json(c, 200, {
    tickets: await supabaseRequest(c.env, `/rest/v1/support_tickets?${query}`)
  })
})

app.onError((error, c) => {
  const status = Number.isInteger(error.status) ? error.status : 503
  if (status >= 500) console.error(`[backend] ${new URL(c.req.url).pathname}: ${error.message}`)
  return json(c, status, {
    error: status >= 500 ? 'The backend could not finish that request.' : error.message
  })
})

app.notFound((c) => json(c, 404, { error: 'That backend route was not found.' }))

export default app
