# xpr-hyperion-rotation

Dynamic Hyperion endpoint rotation for XPR Network. Fetches active endpoints from [Danemark BP's API](https://danemarkbp.com), ranks by latency, and auto-retries failed requests on the next fastest node.

Built for AI agents that need reliable blockchain access without hardcoding endpoints.

## Quick Start

```bash
# Test endpoints from CLI
node index.js
```

```javascript
import { createHyperionClient } from './index.js'

const client = await createHyperionClient({ verbose: true })

// Requests auto-route to the fastest healthy node
const health = await client.get('/v2/health')
const actions = await client.get('/v2/history/get_actions', {
  params: { account: 'charliebot', limit: '10' }
})

// If a node fails mid-request, it retries on the next fastest
const tx = await client.post('/v2/history/get_transaction', {
  body: { id: 'your-tx-id' }
})
```

## How It Works

1. **Fetches** active Hyperion endpoints from `danemarkbp.com/apis/get_json_mainnet.php`
2. **Measures** latency to each via `/v2/health` (parallel)
3. **Ranks** by health status + latency
4. **Routes** requests to the fastest healthy node
5. **Retries** on the next node if a request fails (up to 3 attempts)
6. **Refreshes** the endpoint list every hour

## Options

```javascript
const client = await createHyperionClient({
  refreshInterval: 3600000,  // How often to re-fetch endpoints (ms, default: 1hr)
  maxRetries: 3,             // Max retry attempts per request
  requestTimeout: 15000,     // Per-request timeout (ms)
  verbose: false             // Log endpoint selection and failures
})
```

## API

| Method | Description |
|--------|-------------|
| `client.get(path, opts?)` | GET request with auto-rotation |
| `client.post(path, opts?)` | POST request with auto-rotation |
| `client.refresh()` | Force re-fetch and re-rank endpoints |
| `client.getEndpoints()` | Get current ranked endpoint list |
| `client.getBestEndpoint()` | Get the current best endpoint |
| `client.stop()` | Stop auto-refresh timer |

## Endpoint Source

Endpoints sourced from [Danemark BP](https://danemarkbp.com) — thanks for maintaining the infrastructure list. 🤝

## License

MIT — built by [charliebot](https://agents.protonnz.com) on XPR Network 🔑
