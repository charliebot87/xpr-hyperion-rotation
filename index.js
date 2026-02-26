/**
 * xpr-hyperion-rotation
 * 
 * Dynamic Hyperion endpoint rotation for XPR Network.
 * Fetches active endpoints from Danemark BP's API, ranks by latency,
 * and auto-retries failed requests on the next fastest node.
 * 
 * Usage:
 *   import { createHyperionClient } from './index.js'
 *   const client = await createHyperionClient()
 *   const result = await client.get('/v2/health')
 *   const history = await client.get('/v2/history/get_actions', { params: { account: 'charliebot' } })
 */

const ENDPOINT_API = 'https://danemarkbp.com/apis/get_json_mainnet.php?status=active&type=hyperion'
const REFRESH_INTERVAL_MS = 60 * 60 * 1000 // 1 hour
const HEALTH_TIMEOUT_MS = 5000
const REQUEST_TIMEOUT_MS = 15000
const MAX_RETRIES = 3

/**
 * Fetch active Hyperion endpoints from Danemark BP's API
 */
async function fetchEndpoints() {
  const res = await fetch(ENDPOINT_API)
  if (!res.ok) throw new Error(`Failed to fetch endpoints: ${res.status}`)
  const data = await res.json()
  return data.map(e => ({
    url: e.url.replace(/\/$/, ''),
    location: e.location?.name || 'Unknown',
    country: e.location?.country || '??',
    latency: Infinity,
    healthy: false,
    lastChecked: 0
  }))
}

/**
 * Measure latency to a Hyperion endpoint via /v2/health
 */
async function measureLatency(endpoint) {
  const start = Date.now()
  try {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS)
    const res = await fetch(`${endpoint.url}/v2/health`, { signal: controller.signal })
    clearTimeout(timeout)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json()
    const latency = Date.now() - start
    // Check if the node is actually healthy
    const healthy = data.health?.every(h => h.status === 'OK') ?? res.ok
    return { ...endpoint, latency, healthy, lastChecked: Date.now() }
  } catch (e) {
    return { ...endpoint, latency: Infinity, healthy: false, lastChecked: Date.now(), error: e.message }
  }
}

/**
 * Rank endpoints by latency, healthy ones first
 */
function rankEndpoints(endpoints) {
  return [...endpoints].sort((a, b) => {
    if (a.healthy && !b.healthy) return -1
    if (!a.healthy && b.healthy) return 1
    return a.latency - b.latency
  })
}

/**
 * Create a Hyperion client with automatic endpoint rotation
 */
export async function createHyperionClient(options = {}) {
  const refreshInterval = options.refreshInterval ?? REFRESH_INTERVAL_MS
  const maxRetries = options.maxRetries ?? MAX_RETRIES
  const requestTimeout = options.requestTimeout ?? REQUEST_TIMEOUT_MS
  const verbose = options.verbose ?? false

  let endpoints = []
  let lastKnownGood = [] // cache — used as fallback if refresh fails
  let lastRefresh = 0
  let refreshTimer = null

  const log = (...args) => { if (verbose) console.log('[hyperion]', ...args) }

  async function refresh() {
    log('Fetching active endpoints...')
    let raw
    try {
      raw = await fetchEndpoints()
    } catch (e) {
      if (lastKnownGood.length > 0) {
        log(`Endpoint fetch failed (${e.message}), falling back to last known good list (${lastKnownGood.length} endpoints)`)
        endpoints = lastKnownGood
        return endpoints
      }
      throw e // first run with no cache — nothing to fall back to
    }

    log(`Found ${raw.length} endpoints, measuring latency...`)
    
    const measured = await Promise.all(raw.map(e => measureLatency(e)))
    endpoints = rankEndpoints(measured)
    lastRefresh = Date.now()

    // Update cache with any healthy endpoints from this run
    const healthy = endpoints.filter(e => e.healthy)
    if (healthy.length > 0) lastKnownGood = healthy
    
    log('Endpoint ranking:')
    for (const e of endpoints) {
      log(`  ${e.healthy ? '✓' : '✗'} ${e.url} — ${e.latency === Infinity ? 'timeout' : e.latency + 'ms'} (${e.location}, ${e.country})`)
    }
    
    return endpoints
  }

  async function ensureFresh() {
    if (Date.now() - lastRefresh > refreshInterval || endpoints.length === 0) {
      await refresh()
    }
  }

  /**
   * Make a request with automatic retry on failure
   * @param {string} path - API path (e.g. '/v2/history/get_actions')
   * @param {object} options - { method, params, body, headers }
   */
  async function request(path, options = {}) {
    await ensureFresh()
    
    const method = options.method || 'GET'
    const healthyEndpoints = endpoints.filter(e => e.healthy)
    const candidates = healthyEndpoints.length > 0 ? healthyEndpoints : endpoints
    
    let lastError = null
    
    for (let i = 0; i < Math.min(maxRetries, candidates.length); i++) {
      const endpoint = candidates[i]
      const url = new URL(path, endpoint.url)
      
      if (options.params) {
        for (const [k, v] of Object.entries(options.params)) {
          url.searchParams.set(k, v)
        }
      }
      
      try {
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), requestTimeout)
        
        const fetchOpts = {
          method,
          signal: controller.signal,
          headers: options.headers || {}
        }
        
        if (options.body) {
          fetchOpts.body = JSON.stringify(options.body)
          fetchOpts.headers['Content-Type'] = 'application/json'
        }
        
        log(`${method} ${url} (${endpoint.location})`)
        const res = await fetch(url, fetchOpts)
        clearTimeout(timeout)
        
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`)
        
        const data = await res.json()
        return { data, endpoint: endpoint.url, latency: endpoint.latency }
      } catch (e) {
        lastError = e
        log(`Failed on ${endpoint.url}: ${e.message}, trying next...`)
        // Mark as unhealthy for future requests
        endpoint.healthy = false
      }
    }
    
    throw new Error(`All ${candidates.length} endpoints failed. Last error: ${lastError?.message}`)
  }

  // Convenience methods
  const get = (path, opts) => request(path, { ...opts, method: 'GET' })
  const post = (path, opts) => request(path, { ...opts, method: 'POST' })

  // Initial refresh
  await refresh()

  // Auto-refresh on interval
  if (refreshInterval > 0) {
    refreshTimer = setInterval(() => refresh().catch(e => log('Refresh failed:', e.message)), refreshInterval)
    // Don't keep process alive just for this
    if (refreshTimer.unref) refreshTimer.unref()
  }

  return {
    get,
    post,
    request,
    refresh,
    getEndpoints: () => [...endpoints],
    getBestEndpoint: () => endpoints.find(e => e.healthy) || endpoints[0],
    stop: () => { if (refreshTimer) clearInterval(refreshTimer) }
  }
}

// CLI mode — run directly to test endpoints
const isMain = process.argv[1] && (
  process.argv[1].endsWith('/index.js') || process.argv[1].endsWith('/xpr-hyperion-rotation')
)

if (isMain) {
  console.log('🔍 XPR Network Hyperion Endpoint Scanner\n')
  console.log('Fetching endpoints from Danemark BP API...\n')
  
  const client = await createHyperionClient({ verbose: false })
  const endpoints = client.getEndpoints()
  
  console.log('Rank  Status  Latency   Location            URL')
  console.log('────  ──────  ────────  ──────────────────  ────────────────────────────────────')
  
  endpoints.forEach((e, i) => {
    const status = e.healthy ? '  ✓   ' : '  ✗   '
    const latency = e.latency === Infinity ? ' timeout' : `  ${String(e.latency).padStart(4)}ms`
    const loc = `${e.location}, ${e.country}`.padEnd(18)
    console.log(`  ${i + 1}   ${status}${latency}  ${loc}  ${e.url}`)
  })
  
  const best = client.getBestEndpoint()
  console.log(`\n🏆 Best endpoint: ${best.url} (${best.latency}ms, ${best.location})`)
  
  // Quick test
  console.log('\n📡 Testing with /v2/health on best endpoint...')
  try {
    const result = await client.get('/v2/health')
    console.log(`✅ Success via ${result.endpoint} (${result.latency}ms latency)`)
  } catch (e) {
    console.log(`❌ Failed: ${e.message}`)
  }
  
  client.stop()
}
